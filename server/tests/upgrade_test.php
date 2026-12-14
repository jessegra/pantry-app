<?php
// The households upgrade, run against a database in the layout the live server had
// before it (docs/FAMILY_PLAN.md, step 1): nothing is lost, everything becomes
// household 1, signed-in devices stay signed in, and a second household can then
// reuse the same record ids. Needs MySQL: CI's server job runs it.
//   DB_HOST=127.0.0.1 DB_USER=root DB_PASSWORD=root php server/tests/upgrade_test.php
declare(strict_types=1);

require __DIR__ . '/../api/lib/http.php';
require __DIR__ . '/../api/lib/db.php';
require __DIR__ . '/../api/lib/auth.php';

$failures = 0;
function check(string $name, mixed $got, mixed $want): void
{
    global $failures;
    if ($got === $want) {
        echo "ok   $name\n";
        return;
    }
    $failures++;
    echo "FAIL $name\n  want: " . json_encode($want) . "\n  got:  " . json_encode($got) . "\n";
}

$host = getenv('DB_HOST') ?: '127.0.0.1';
$root = new PDO("mysql:host=$host", getenv('DB_USER') ?: 'root', getenv('DB_PASSWORD') ?: 'root', [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
]);
$root->exec('DROP DATABASE IF EXISTS pantry_upgrade');
$root->exec('CREATE DATABASE pantry_upgrade CHARACTER SET utf8mb4');
$pdo = db_connect(['db' => [
    'host' => $host,
    'name' => 'pantry_upgrade',
    'user' => getenv('DB_USER') ?: 'root',
    'password' => getenv('DB_PASSWORD') ?: 'root',
]]);

// The live server's layout before households (copied from the previous db.php).
$pdo->exec('CREATE TABLE records (tbl VARCHAR(32) NOT NULL, id VARCHAR(64) NOT NULL, data MEDIUMTEXT NULL,
    deleted TINYINT(1) NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, seq BIGINT NOT NULL,
    PRIMARY KEY (tbl, id), KEY by_seq (seq)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
$pdo->exec('CREATE TABLE counters (name VARCHAR(32) NOT NULL PRIMARY KEY, value BIGINT NOT NULL) ENGINE=InnoDB');
$pdo->exec("INSERT INTO counters VALUES ('seq', 2)");
$pdo->exec('CREATE TABLE devices (token_hash CHAR(64) NOT NULL PRIMARY KEY, name VARCHAR(100) NOT NULL,
    created_at BIGINT NOT NULL, last_seen BIGINT NOT NULL, user_id INT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
$pdo->exec('CREATE TABLE login_failures (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, ip VARCHAR(45) NOT NULL,
    at BIGINT NOT NULL, KEY by_ip (ip, at)) ENGINE=InnoDB');
$pdo->exec('CREATE TABLE meta (k VARCHAR(32) NOT NULL PRIMARY KEY, v VARCHAR(255) NOT NULL) ENGINE=InnoDB');
$pdo->exec('CREATE TABLE users (id INT NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(60) NOT NULL,
    name_key VARCHAR(60) NOT NULL, password_hash VARCHAR(255) NOT NULL, from_config TINYINT(1) NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL, UNIQUE KEY by_name (name_key)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
$pdo->exec('CREATE TABLE invites (code_hash CHAR(64) NOT NULL PRIMARY KEY, name VARCHAR(60) NULL, user_id INT NULL,
    created_by INT NOT NULL, expires_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');

// Data as a household with two people, two phones and a pantry would have it.
$hash = password_hash('the-household-password', PASSWORD_DEFAULT);
$pdo->prepare("INSERT INTO users (id, name, name_key, password_hash, from_config, created_at) VALUES (1, 'Jo', 'jo', ?, 1, 1)")->execute([$hash]);
$pdo->exec("INSERT INTO users (id, name, name_key, password_hash, from_config, created_at) VALUES (2, 'Kim', 'kim', 'x', 0, 1)");
$pdo->exec("INSERT INTO devices VALUES ('" . str_repeat('a', 64) . "', 'Jo phone', 1, 1, 1), ('" . str_repeat('b', 64) . "', 'Kim phone', 1, 1, 2)");
$pdo->exec("INSERT INTO records VALUES ('items', 'it-milk', '{\"name\":\"Milk\"}', 0, 100, 1), ('recipes', 'rc-1', '{\"name\":\"Tacos\"}', 0, 200, 2)");
$pdo->exec("INSERT INTO invites VALUES ('" . str_repeat('c', 64) . "', 'Ann', NULL, 1, " . (now_ms() + 3600000) . ')');
$pdo->prepare("INSERT INTO meta VALUES ('password_fp', ?)")->execute([hash('sha256', $hash)]);

db_migrate($pdo);

check('every record is household 1', $pdo->query('SELECT household_id, tbl, id FROM records ORDER BY seq')->fetchAll(), [
    ['household_id' => 1, 'tbl' => 'items', 'id' => 'it-milk'],
    ['household_id' => 1, 'tbl' => 'recipes', 'id' => 'rc-1'],
]);
check('record data untouched', $pdo->query("SELECT data FROM records WHERE id = 'it-milk'")->fetchColumn(), '{"name":"Milk"}');
check('every person is household 1', $pdo->query('SELECT household_id FROM users ORDER BY id')->fetchAll(PDO::FETCH_COLUMN), [1, 1]);
check('the first household exists, in family 1', $pdo->query('SELECT id, family_id FROM households')->fetchAll(), [
    ['id' => 1, 'family_id' => 1],
]);
check('a waiting invite is still a person invite', $pdo->query('SELECT kind, name, household_id FROM invites')->fetchAll(), [
    ['kind' => 'person', 'name' => 'Ann', 'household_id' => null],
]);
check('schema marked upgraded', $pdo->query("SELECT v FROM meta WHERE k = 'schema'")->fetchColumn(), SCHEMA_VERSION);

// Signed-in phones stay signed in: the household password hasn't changed.
auth_check_password_version($pdo, ['household_password_hash' => $hash]);
check('both phones still signed in', (int) $pdo->query('SELECT COUNT(*) FROM devices')->fetchColumn(), 2);
$session = (function () use ($pdo) {
    $stmt = $pdo->prepare('SELECT d.user_id, u.household_id FROM devices d JOIN users u ON u.id = d.user_id WHERE d.token_hash = ?');
    $stmt->execute([str_repeat('a', 64)]);
    return $stmt->fetch();
})();
check('a phone signs in to household 1', $session, ['user_id' => 1, 'household_id' => 1]);

// A second household can now use the same record id.
$pdo->exec("INSERT INTO households (name, family_id, created_at) VALUES ('Second', 1, 1)");
$pdo->exec("INSERT INTO records (household_id, tbl, id, data, deleted, updated_at, seq) VALUES (2, 'items', 'it-milk', '{}', 0, 1, 3)");
check('same id, two households', (int) $pdo->query("SELECT COUNT(*) FROM records WHERE id = 'it-milk'")->fetchColumn(), 2);

// Running it again changes nothing (and returns at once).
db_migrate($pdo);
check('second run is a no-op', (int) $pdo->query('SELECT COUNT(*) FROM households')->fetchColumn(), 2);

$root->exec('DROP DATABASE pantry_upgrade');
echo $failures ? "\n$failures failed\n" : "\nall passed\n";
exit($failures ? 1 : 0);
