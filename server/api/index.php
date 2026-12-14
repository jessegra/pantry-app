<?php
// Pantry sync API (PHP 8.4, MySQL 5.7). See docs/SYNC_PLAN.md.
//   GET  /api/health            no auth; is PHP + the database working
//   POST /api/login             { name, password, device } -> { token, serverEmpty, user, household }
//   POST /api/code              { code } -> { kind: person|reset|household, name? } (doesn't use it)
//   POST /api/join              { code, password, device, name?, household? } -> same as login
//                               (name and household: a code that starts a new household)
//   POST /api/push              { changes: [...] } -> { accepted, ignored }
//   GET  /api/pull?since=&limit -> { changes, cursor, more }
//   GET  /api/me                -> { user, household, people: [{ id, name, devices }] }
//   POST /api/household/rename  { name }
//   GET  /api/family/recipes    -> { recipes: [{ household, recipe }] }: other households' shared ones
//   POST /api/households/invite -> { name, code, expiresAt }: someone starts their own household
//   POST /api/invite            { name } -> { name, code, expiresAt }
//   POST /api/people/code       { userId } -> { name, code, expiresAt } (a forgotten password)
//   POST /api/people/rename     { userId, name }
//   POST /api/people/sign-out   { userId }: that person's devices
//   POST /api/people/remove     { userId }: someone else
//   POST /api/devices/remove    { deviceId }: one device (an id from /me)
//   POST /api/recipes/import    { url } -> { name, ingredients[], steps, servings?, sourceUrl }
//   POST /api/logout            this device
//   POST /api/logout-all        every device of everyone in this household
// Several households share the server (docs/FAMILY_PLAN.md); every signed-in route
// works on the caller's household only.
// People: docs/USERS_PLAN.md.
// Signed-in requests carry the device token in X-Pantry-Token (shared hosts often
// strip the Authorization header before PHP sees it).
declare(strict_types=1);

require __DIR__ . '/lib/http.php';
require __DIR__ . '/lib/db.php';
require __DIR__ . '/lib/auth.php';
require __DIR__ . '/lib/sync.php';
require __DIR__ . '/lib/recipe_import.php';

try {
    $configPath = getenv('PANTRY_API_CONFIG') ?: __DIR__ . '/config.php';
    if (!is_file($configPath)) {
        throw new HttpError(503, 'Sync is not configured on this server yet');
    }
    $config = require $configPath;
    $route = route_path();
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

    if ($route === '/health' && $method === 'GET') {
        try {
            $pdo = db_connect($config);
            db_migrate($pdo);
            send_json(200, ['ok' => true, 'php' => PHP_VERSION, 'db' => true]);
        } catch (PDOException $e) {
            error_log('pantry health: ' . $e->getMessage());
            send_json(503, ['ok' => false, 'php' => PHP_VERSION, 'db' => false]);
        }
        return;
    }

    $pdo = db_connect($config);
    db_migrate($pdo);
    auth_check_password_version($pdo, $config);

    switch ("$method $route") {
        case 'POST /login':
            send_json(200, auth_login($pdo, read_json()));
            break;
        case 'POST /code':
            send_json(200, people_check_code($pdo, read_json()));
            break;
        case 'POST /join':
            send_json(200, people_join($pdo, read_json()));
            break;
        case 'GET /me':
            send_json(200, people_me($pdo, auth_require($pdo)));
            break;
        case 'POST /invite':
            send_json(200, people_invite($pdo, auth_require($pdo), read_json()));
            break;
        case 'GET /family/recipes':
            send_json(200, family_recipes($pdo, auth_require($pdo)));
            break;
        case 'POST /households/invite':
            send_json(200, households_invite($pdo, auth_require($pdo)));
            break;
        case 'POST /household/rename':
            send_json(200, household_rename($pdo, auth_require($pdo), read_json()));
            break;
        case 'POST /people/code':
            send_json(200, people_code($pdo, auth_require($pdo), read_json()));
            break;
        case 'POST /people/rename':
            send_json(200, people_rename($pdo, auth_require($pdo), read_json()));
            break;
        case 'POST /people/sign-out':
            people_sign_out($pdo, auth_require($pdo), read_json());
            send_json(200, ['ok' => true]);
            break;
        case 'POST /recipes/import':
            auth_require($pdo); // signed-in households only: it fetches pages for the caller
            send_json(200, recipe_import(read_json()));
            break;
        case 'POST /devices/remove':
            people_remove_device($pdo, auth_require($pdo), read_json());
            send_json(200, ['ok' => true]);
            break;
        case 'POST /people/remove':
            people_remove($pdo, auth_require($pdo), read_json());
            send_json(200, ['ok' => true]);
            break;
        case 'POST /push':
            send_json(200, sync_push($pdo, auth_require($pdo), read_json()));
            break;
        case 'GET /pull':
            send_json(200, sync_pull($pdo, auth_require($pdo), $_GET));
            break;
        case 'POST /logout':
            auth_logout($pdo, auth_require($pdo));
            send_json(200, ['ok' => true]);
            break;
        case 'POST /logout-all':
            auth_logout_all($pdo, auth_require($pdo));
            send_json(200, ['ok' => true]);
            break;
        default:
            throw new HttpError(404, 'Not found');
    }
} catch (HttpError $e) {
    send_json($e->status, ['error' => $e->getMessage()], $e->headers);
} catch (Throwable $e) {
    error_log('pantry api: ' . $e);
    send_json(500, ['error' => 'Server error']);
}
