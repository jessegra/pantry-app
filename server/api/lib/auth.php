<?php
declare(strict_types=1);

// Signing in, and the people who can (docs/USERS_PLAN.md). Several households share
// this server (docs/FAMILY_PLAN.md): every person belongs to one, and everything here
// is limited to the signed-in person's household. Names are unique across the site,
// so name + password says which household.

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const INVITE_TTL_MS = 24 * 3600 * 1000;
const PASSWORD_MIN = 8;
const NAME_MAX = 60;
const HOUSEHOLD_NAME_MAX = 80;
// No look-alikes (0/O, 1/I/L).
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** The household that existed before there were households: the config's owner's. */
const FIRST_HOUSEHOLD = 1;

/** A signed-in device: whose it is, and which household they're in. */
final class Session
{
    public function __construct(
        public readonly string $tokenHash,
        public readonly int $userId,
        public readonly int $householdId,
    ) {
    }
}

/**
 * The first person comes from the config's household password, in the first
 * household. When that password changes, it becomes their new password and only
 * their devices are signed out (the way back in if it's forgotten).
 */
function auth_check_password_version(PDO $pdo, array $config): void
{
    $hash = (string) $config['household_password_hash'];
    $fingerprint = hash('sha256', $hash);
    $stmt = $pdo->prepare("SELECT v FROM meta WHERE k = 'password_fp'");
    $stmt->execute();
    $stored = $stmt->fetchColumn();
    $first = (int) $pdo->query('SELECT COUNT(*) FROM users')->fetchColumn() === 0;
    if ($stored === $fingerprint && !$first) {
        return;
    }
    $pdo->beginTransaction();
    try {
        if ($first) {
            $name = trim((string) ($config['owner_name'] ?? '')) ?: 'Owner';
            insert_user($pdo, $name, $hash, FIRST_HOUSEHOLD, true);
            $id = (int) $pdo->lastInsertId();
            if ($stored === $fingerprint) {
                // Upgrading: devices signed in with the household password are this person's.
                $pdo->prepare('UPDATE devices SET user_id = ? WHERE user_id IS NULL')->execute([$id]);
            } else {
                $pdo->exec('DELETE FROM devices');
            }
        } else {
            $id = (int) $pdo->query('SELECT id FROM users WHERE from_config = 1 LIMIT 1')->fetchColumn();
            if ($id === 0) {
                // That person was removed: the household password brings an "Owner" back.
                $name = name_taken($pdo, 'Owner') ? 'Owner ' . bin2hex(random_bytes(2)) : 'Owner';
                insert_user($pdo, $name, $hash, FIRST_HOUSEHOLD, true);
            } else {
                $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([$hash, $id]);
                $pdo->prepare('DELETE FROM devices WHERE user_id = ?')->execute([$id]);
            }
        }
        $pdo->prepare("REPLACE INTO meta (k, v) VALUES ('password_fp', ?)")->execute([$fingerprint]);
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
}

function insert_user(PDO $pdo, string $name, string $hash, int $householdId, bool $fromConfig = false): int
{
    $pdo->prepare(
        'INSERT INTO users (name, name_key, password_hash, from_config, created_at, household_id) VALUES (?, ?, ?, ?, ?, ?)'
    )->execute([$name, name_key($name), $hash, $fromConfig ? 1 : 0, now_ms(), $householdId]);
    return (int) $pdo->lastInsertId();
}

/** How names compare: case and spacing don't count. */
function name_key(string $name): string
{
    return strtolower(preg_replace('/\s+/u', ' ', trim($name)) ?? '');
}

/** A name as typed: trimmed, at most `$max` characters, not empty. */
function clean_name(mixed $name, int $max = NAME_MAX, string $what = 'A name'): string
{
    if (!is_string($name)) {
        throw new HttpError(400, "$what is needed");
    }
    $chars = preg_split('//u', preg_replace('/\s+/u', ' ', trim($name)) ?? '', -1, PREG_SPLIT_NO_EMPTY) ?: [];
    $clean = implode('', array_slice($chars, 0, $max));
    if ($clean === '') {
        throw new HttpError(400, "$what is needed");
    }
    return $clean;
}

function clean_device(mixed $device): string
{
    $d = is_string($device)
        ? implode('', array_slice(preg_split('//u', trim($device), -1, PREG_SPLIT_NO_EMPTY) ?: [], 0, 100))
        : '';
    return $d !== '' ? $d : 'Device';
}

/** Too many wrong passwords or codes from this address lately: a 429. */
function auth_limit(PDO $pdo): void
{
    $pdo->prepare('DELETE FROM login_failures WHERE at < ?')->execute([now_ms() - LOGIN_WINDOW_MS]);
    $count = $pdo->prepare('SELECT COUNT(*) FROM login_failures WHERE ip = ?');
    $count->execute([client_ip()]);
    if ((int) $count->fetchColumn() >= LOGIN_MAX_FAILURES) {
        throw new HttpError(429, 'Too many attempts. Try again in a few minutes.', ['Retry-After' => '900']);
    }
}

function auth_fail(PDO $pdo, string $message): never
{
    $pdo->prepare('INSERT INTO login_failures (ip, at) VALUES (?, ?)')->execute([client_ip(), now_ms()]);
    usleep(300000); // slows guessing a little more
    throw new HttpError(401, $message);
}

/** A new device token for a person, and what the client needs to start. */
function auth_issue(PDO $pdo, int $userId, mixed $device): array
{
    $now = now_ms();
    $token = bin2hex(random_bytes(32));
    $pdo->prepare('INSERT INTO devices (token_hash, name, created_at, last_seen, user_id) VALUES (?, ?, ?, ?, ?)')
        ->execute([hash('sha256', $token), clean_device($device), $now, $now, $userId]);
    $householdId = user_household($pdo, $userId);
    $count = $pdo->prepare('SELECT COUNT(*) FROM records WHERE household_id = ? AND deleted = 0');
    $count->execute([$householdId]);
    return [
        'token' => $token,
        // Is this person's household's pantry still empty on the server?
        'serverEmpty' => (int) $count->fetchColumn() === 0,
        'user' => person($pdo, $userId),
        'household' => household($pdo, $householdId),
    ];
}

/**
 * Name + password. A name that matches no one falls back to the passwords of the
 * first household (older app versions sent only a password, and they all belong
 * there). Rate-limited per address.
 */
function auth_login(PDO $pdo, array $body): array
{
    auth_limit($pdo);
    $password = $body['password'] ?? null;
    if (!is_string($password) || $password === '') {
        auth_fail($pdo, 'Wrong password');
    }
    $key = is_string($body['name'] ?? null) ? name_key($body['name']) : '';
    $stmt = $pdo->prepare('SELECT id, password_hash FROM users WHERE name_key = ?');
    $stmt->execute([$key]);
    $candidates = $stmt->fetchAll();
    if (!$candidates) {
        $stmt = $pdo->prepare('SELECT id, password_hash FROM users WHERE household_id = ? ORDER BY id');
        $stmt->execute([FIRST_HOUSEHOLD]);
        $candidates = $stmt->fetchAll();
    }
    foreach ($candidates as $u) {
        if (password_verify($password, $u['password_hash'])) {
            return auth_issue($pdo, (int) $u['id'], $body['device'] ?? null);
        }
    }
    auth_fail($pdo, 'Wrong name or password');
}

/** The signed-in device, or a 401. The token travels in X-Pantry-Token. */
function auth_require(PDO $pdo): Session
{
    $token = $_SERVER['HTTP_X_PANTRY_TOKEN'] ?? '';
    if (!is_string($token) || !preg_match('/^[0-9a-f]{64}$/', $token)) {
        throw new HttpError(401, 'Not signed in');
    }
    $hash = hash('sha256', $token);
    $stmt = $pdo->prepare(
        'SELECT d.last_seen, d.user_id, u.household_id FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?'
    );
    $stmt->execute([$hash]);
    $row = $stmt->fetch();
    if ($row === false) {
        throw new HttpError(401, 'Not signed in');
    }
    $now = now_ms();
    if ($now - (int) $row['last_seen'] > 3600 * 1000) {
        $pdo->prepare('UPDATE devices SET last_seen = ? WHERE token_hash = ?')->execute([$now, $hash]);
    }
    return new Session($hash, (int) $row['user_id'], (int) $row['household_id']);
}

function auth_logout(PDO $pdo, Session $s): void
{
    $pdo->prepare('DELETE FROM devices WHERE token_hash = ?')->execute([$s->tokenHash]);
}

/** Every device of everyone in this household (a lost phone). Other households are untouched. */
function auth_logout_all(PDO $pdo, Session $s): void
{
    $pdo->prepare('DELETE d FROM devices d JOIN users u ON u.id = d.user_id WHERE u.household_id = ?')
        ->execute([$s->householdId]);
}

// ---------- Households ----------

function user_household(PDO $pdo, int $userId): int
{
    $stmt = $pdo->prepare('SELECT household_id FROM users WHERE id = ?');
    $stmt->execute([$userId]);
    return (int) $stmt->fetchColumn();
}

/** @return array{id: string, name: string} */
function household(PDO $pdo, int $id): array
{
    $stmt = $pdo->prepare('SELECT id, name FROM households WHERE id = ?');
    $stmt->execute([$id]);
    $h = $stmt->fetch();
    if ($h === false) {
        throw new HttpError(404, 'No such household');
    }
    return ['id' => (string) $h['id'], 'name' => $h['name']];
}

function household_rename(PDO $pdo, Session $s, array $body): array
{
    $name = clean_name($body['name'] ?? null, HOUSEHOLD_NAME_MAX, 'A household name');
    $pdo->prepare('UPDATE households SET name = ? WHERE id = ?')->execute([$name, $s->householdId]);
    return household($pdo, $s->householdId);
}

// ---------- People ----------

/** @return array{id: string, name: string} */
function person(PDO $pdo, int $id): array
{
    $stmt = $pdo->prepare('SELECT id, name FROM users WHERE id = ?');
    $stmt->execute([$id]);
    $u = $stmt->fetch();
    if ($u === false) {
        throw new HttpError(404, 'No such person');
    }
    return ['id' => (string) $u['id'], 'name' => $u['name']];
}

/**
 * Someone in the signed-in person's household. Anyone else is "No such person":
 * another household's people can't be renamed, reset, signed out or removed.
 */
function member(PDO $pdo, Session $s, mixed $userId): array
{
    $stmt = $pdo->prepare('SELECT id, name FROM users WHERE id = ? AND household_id = ?');
    $stmt->execute([(int) $userId, $s->householdId]);
    $u = $stmt->fetch();
    if ($u === false) {
        throw new HttpError(404, 'No such person');
    }
    return ['id' => (string) $u['id'], 'name' => $u['name']];
}

/** Who I am, my household, and its people with their devices. */
function people_me(PDO $pdo, Session $s): array
{
    $devices = [];
    $stmt = $pdo->prepare(
        'SELECT d.token_hash, d.user_id, d.name, d.last_seen FROM devices d JOIN users u ON u.id = d.user_id
         WHERE u.household_id = ? ORDER BY d.last_seen DESC'
    );
    $stmt->execute([$s->householdId]);
    foreach ($stmt->fetchAll() as $d) {
        $devices[(int) $d['user_id']][] = [
            // A short handle for removing it: part of the token's hash, no use for signing in.
            'id' => substr($d['token_hash'], 0, 16),
            'name' => $d['name'],
            'lastSeen' => (int) $d['last_seen'],
            'current' => $d['token_hash'] === $s->tokenHash,
        ];
    }
    $people = [];
    $stmt = $pdo->prepare('SELECT id, name FROM users WHERE household_id = ? ORDER BY id');
    $stmt->execute([$s->householdId]);
    foreach ($stmt->fetchAll() as $u) {
        $people[] = ['id' => (string) $u['id'], 'name' => $u['name'], 'devices' => $devices[(int) $u['id']] ?? []];
    }
    return [
        'user' => person($pdo, $s->userId),
        'household' => household($pdo, $s->householdId),
        'people' => $people,
    ];
}

/** Names are unique across the whole site (they say which household), invites included. */
function name_taken(PDO $pdo, string $name, ?int $except = null): bool
{
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM users WHERE name_key = ? AND id <> ?');
    $stmt->execute([name_key($name), $except ?? 0]);
    if ((int) $stmt->fetchColumn() > 0) {
        return true;
    }
    $stmt = $pdo->prepare('SELECT name FROM invites WHERE name IS NOT NULL AND expires_at > ?');
    $stmt->execute([now_ms()]);
    foreach ($stmt->fetchAll() as $i) {
        if (name_key($i['name']) === name_key($name)) {
            return true;
        }
    }
    return false;
}

function new_code(): string
{
    $code = '';
    for ($i = 0; $i < 8; $i++) {
        $code .= CODE_ALPHABET[random_int(0, strlen(CODE_ALPHABET) - 1)];
    }
    return substr($code, 0, 4) . '-' . substr($code, 4);
}

/** "abcd efgh", "ABCD-EFGH" and "abcdefgh" are the same code. */
function code_hash(string $code): string
{
    return hash('sha256', strtoupper(preg_replace('/[^0-9a-z]/i', '', $code) ?? ''));
}

/**
 * kind 'person': someone new joins this household (name set by the inviter).
 * kind 'household': someone starts a new household in this family.
 * A user_id makes it a new-password code for that person.
 */
function store_code(PDO $pdo, Session $s, string $kind, ?string $name, ?int $userId): array
{
    $pdo->prepare('DELETE FROM invites WHERE expires_at < ?')->execute([now_ms()]);
    if ($userId !== null) {
        // One live code per person: a new one replaces the last.
        $pdo->prepare('DELETE FROM invites WHERE user_id = ?')->execute([$userId]);
    }
    $code = new_code();
    $expires = now_ms() + INVITE_TTL_MS;
    $pdo->prepare(
        'INSERT INTO invites (code_hash, kind, name, user_id, household_id, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )->execute([code_hash($code), $kind, $name, $userId, $kind === 'household' ? null : $s->householdId, $s->userId, $expires]);
    return ['code' => $code, 'expiresAt' => $expires];
}

/** A one-time code for someone new to join this household. */
function people_invite(PDO $pdo, Session $s, array $body): array
{
    $name = clean_name($body['name'] ?? null);
    if (name_taken($pdo, $name)) {
        throw new HttpError(409, "Someone is already called $name");
    }
    return ['name' => $name] + store_code($pdo, $s, 'person', $name, null);
}

/** A one-time code for someone to start their own household in this family. */
function households_invite(PDO $pdo, Session $s): array
{
    return ['name' => 'a new household'] + store_code($pdo, $s, 'household', null, null);
}

/** A one-time code for someone in this household to set a new password. */
function people_code(PDO $pdo, Session $s, array $body): array
{
    $user = member($pdo, $s, $body['userId'] ?? 0);
    return ['name' => $user['name']] + store_code($pdo, $s, 'person', null, (int) $user['id']);
}

/**
 * What a code is for, without using it: the app asks the right questions next.
 * A wrong code counts toward the same limit as a wrong password.
 * -> { kind: 'person' (name: who joins) | 'reset' (name: whose password) | 'household' }
 */
function people_check_code(PDO $pdo, array $body): array
{
    auth_limit($pdo);
    $code = $body['code'] ?? null;
    $stmt = $pdo->prepare('SELECT kind, name, user_id FROM invites WHERE code_hash = ? AND expires_at > ?');
    $stmt->execute([is_string($code) ? code_hash($code) : '', now_ms()]);
    $invite = $stmt->fetch();
    if ($invite === false) {
        auth_fail($pdo, 'That code isn’t right, or it has expired');
    }
    if ($invite['user_id'] !== null) {
        return ['kind' => 'reset', 'name' => person($pdo, (int) $invite['user_id'])['name']];
    }
    return $invite['kind'] === 'household' ? ['kind' => 'household'] : ['kind' => 'person', 'name' => $invite['name']];
}

/**
 * Uses a code: joins a household as the invited person, sets a forgotten password,
 * or (a household code) starts a new household, taking `name` (yours) and
 * `household` (its name). Nothing is used up unless it all works.
 */
function people_join(PDO $pdo, array $body): array
{
    auth_limit($pdo);
    $code = $body['code'] ?? null;
    $password = $body['password'] ?? null;
    if (!is_string($password) || strlen($password) < PASSWORD_MIN) {
        throw new HttpError(400, 'Choose a password of at least ' . PASSWORD_MIN . ' characters');
    }
    $stmt = $pdo->prepare(
        'SELECT kind, name, user_id, household_id, created_by FROM invites WHERE code_hash = ? AND expires_at > ?'
    );
    $stmt->execute([is_string($code) ? code_hash($code) : '', now_ms()]);
    $invite = $stmt->fetch();
    if ($invite === false) {
        auth_fail($pdo, 'That code isn’t right, or it has expired');
    }
    $hash = password_hash($password, PASSWORD_DEFAULT);
    $pdo->beginTransaction();
    try {
        $pdo->prepare('DELETE FROM invites WHERE code_hash = ?')->execute([code_hash($code)]);
        if ($invite['user_id'] !== null) {
            $id = (int) $invite['user_id'];
            person($pdo, $id); // still here?
            $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([$hash, $id]);
            // Someone else reset it (a lost phone, a forgotten password): their other
            // devices sign in again. A code they made for themselves, from a device
            // they're signed in on, leaves those devices be.
            if ((int) $invite['created_by'] !== $id) {
                $pdo->prepare('DELETE FROM devices WHERE user_id = ?')->execute([$id]);
            }
        } elseif ($invite['kind'] === 'household') {
            $name = clean_name($body['name'] ?? null, NAME_MAX, 'Your name');
            if (name_taken($pdo, $name)) {
                throw new HttpError(409, "Someone is already called $name. Try adding an initial.");
            }
            $householdName = is_string($body['household'] ?? null) && trim($body['household']) !== ''
                ? clean_name($body['household'], HOUSEHOLD_NAME_MAX, 'A household name')
                : "{$name}’s home"; // braces: PHP would read the ’ as part of the variable's name
            // In the same family as the household that invited them.
            $family = $pdo->prepare('SELECT h.family_id FROM households h JOIN users u ON u.household_id = h.id WHERE u.id = ?');
            $family->execute([(int) $invite['created_by']]);
            $pdo->prepare('INSERT INTO households (name, family_id, created_at) VALUES (?, ?, ?)')
                ->execute([$householdName, $family->fetchColumn() ?: null, now_ms()]);
            $id = insert_user($pdo, $name, $hash, (int) $pdo->lastInsertId());
        } else {
            $name = $invite['name'];
            if (name_taken($pdo, $name)) {
                // Taken since (renamed onto it): still let them in, with a told-apart name.
                $name .= ' 2';
            }
            $householdId = $invite['household_id'] !== null
                ? (int) $invite['household_id']
                : user_household($pdo, (int) $invite['created_by']); // invites from before households
            $id = insert_user($pdo, $name, $hash, $householdId);
        }
        $result = auth_issue($pdo, $id, $body['device'] ?? null);
        $pdo->commit();
        return $result;
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
}

function people_rename(PDO $pdo, Session $s, array $body): array
{
    $user = member($pdo, $s, $body['userId'] ?? 0);
    $name = clean_name($body['name'] ?? null);
    if (name_taken($pdo, $name, (int) $user['id'])) {
        throw new HttpError(409, "Someone is already called $name");
    }
    $pdo->prepare('UPDATE users SET name = ?, name_key = ? WHERE id = ?')->execute([$name, name_key($name), $user['id']]);
    return ['id' => $user['id'], 'name' => $name];
}

/** Signs out every device of one person in this household (yourself included, if it's you). */
function people_sign_out(PDO $pdo, Session $s, array $body): void
{
    $user = member($pdo, $s, $body['userId'] ?? 0);
    $pdo->prepare('DELETE FROM devices WHERE user_id = ?')->execute([$user['id']]);
    $pdo->prepare('DELETE FROM invites WHERE user_id = ?')->execute([$user['id']]);
}

/** Removes someone else from this household. Their changes stay; their devices are signed out. */
function people_remove(PDO $pdo, Session $s, array $body): void
{
    $user = member($pdo, $s, $body['userId'] ?? 0);
    if ((int) $user['id'] === $s->userId) {
        throw new HttpError(400, 'You can’t remove yourself. Someone else can.');
    }
    $pdo->beginTransaction();
    try {
        $pdo->prepare('DELETE FROM devices WHERE user_id = ?')->execute([$user['id']]);
        $pdo->prepare('DELETE FROM invites WHERE user_id = ?')->execute([$user['id']]);
        $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$user['id']]);
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
}

/** Signs one device in this household out (a phone no longer used, or a stray sign-in). */
function people_remove_device(PDO $pdo, Session $s, array $body): void
{
    $id = $body['deviceId'] ?? null;
    if (!is_string($id) || !preg_match('/^[0-9a-f]{16}$/', $id)) {
        throw new HttpError(400, 'No such device');
    }
    $stmt = $pdo->prepare(
        'DELETE d FROM devices d JOIN users u ON u.id = d.user_id WHERE LEFT(d.token_hash, 16) = ? AND u.household_id = ?'
    );
    $stmt->execute([$id, $s->householdId]);
    if ($stmt->rowCount() === 0) {
        throw new HttpError(404, 'No such device');
    }
}

// ---------- Family recipes (docs/FAMILY_PLAN.md, step 3) ----------

/**
 * Recipes the other households in this family share (their "Share with family"
 * switch is on). Only those: never their pantry, list, people or unshared recipes.
 * Their pantry links and who-changed-what are left out; they mean nothing elsewhere.
 * -> { recipes: [{ household: { id, name }, recipe }] }
 */
function family_recipes(PDO $pdo, Session $s): array
{
    $stmt = $pdo->prepare('SELECT family_id FROM households WHERE id = ?');
    $stmt->execute([$s->householdId]);
    $family = $stmt->fetchColumn();
    if ($family === false || $family === null) {
        return ['recipes' => []];
    }
    $stmt = $pdo->prepare(
        "SELECT r.household_id, h.name, r.data FROM records r JOIN households h ON h.id = r.household_id
         WHERE h.family_id = ? AND r.household_id <> ? AND r.tbl = 'recipes' AND r.deleted = 0
         ORDER BY h.name, r.household_id"
    );
    $stmt->execute([(int) $family, $s->householdId]);
    $out = [];
    foreach ($stmt->fetchAll() as $row) {
        $recipe = json_decode((string) $row['data'], true);
        if (!is_array($recipe) || ($recipe['shared'] ?? false) !== true) {
            continue;
        }
        unset($recipe['createdBy'], $recipe['updatedBy']);
        if (is_array($recipe['ingredients'] ?? null)) {
            foreach ($recipe['ingredients'] as &$ing) {
                if (is_array($ing)) {
                    unset($ing['itemId'], $ing['substituteIds']);
                }
            }
            unset($ing);
        }
        $out[] = ['household' => ['id' => (string) $row['household_id'], 'name' => $row['name']], 'recipe' => $recipe];
    }
    return ['recipes' => $out];
}
