<?php
// Tests for reading recipes from web pages (server/api/lib/recipe_import.php).
// Run: php server/tests/recipe_import_test.php  (CI's server job runs it.)
declare(strict_types=1);

require __DIR__ . '/../api/lib/http.php';
require __DIR__ . '/../api/lib/recipe_import.php';

$failures = 0;
function check(string $name, mixed $got, mixed $want): void
{
    global $failures;
    if ($got === $want) {
        echo "ok   $name\n";
        return;
    }
    $failures++;
    echo "FAIL $name\n  want: " . json_encode($want, JSON_UNESCAPED_UNICODE) . "\n  got:  " . json_encode($got, JSON_UNESCAPED_UNICODE) . "\n";
}
function refused(string $url): string
{
    try {
        import_check_url($url);
        return 'allowed';
    } catch (HttpError $e) {
        return "refused $e->status";
    }
}
$page = fn (string $json) => "<html><head><script type=\"application/ld+json\">$json</script></head><body></body></html>";

// A plain Recipe with HowToStep steps and a yield like "4 servings".
check('plain recipe', recipe_from_html($page(json_encode([
    '@context' => 'https://schema.org',
    '@type' => 'Recipe',
    'name' => 'Banana &amp; Oat Muffins',
    'recipeYield' => ['12', '12 muffins'],
    'recipeIngredient' => ['2 ripe bananas', ' 1 cup  oats ', '<b>1 egg</b>'],
    'recipeInstructions' => [
        ['@type' => 'HowToStep', 'text' => 'Mash the bananas.'],
        ['@type' => 'HowToStep', 'text' => 'Stir in the rest; bake 20 minutes.'],
    ],
]))), [
    'name' => 'Banana & Oat Muffins',
    'ingredients' => ['2 ripe bananas', '1 cup oats', '1 egg'],
    'steps' => "Mash the bananas.\nStir in the rest; bake 20 minutes.",
    'servings' => 12,
]);

// Inside @graph (Yoast and most WordPress sites), with grouped steps and @type as a list.
check('graph and sections', recipe_from_html($page(json_encode([
    '@context' => 'https://schema.org',
    '@graph' => [
        ['@type' => 'WebPage', 'name' => 'Not this'],
        [
            '@type' => ['Recipe', 'NewsArticle'],
            'name' => 'Lasagna',
            'recipeYield' => '6 servings',
            'recipeIngredient' => ['1 lb noodles'],
            'recipeInstructions' => [
                ['@type' => 'HowToSection', 'name' => 'Sauce', 'itemListElement' => [['@type' => 'HowToStep', 'text' => 'Simmer.']]],
                ['@type' => 'HowToSection', 'name' => 'Assemble', 'itemListElement' => [['@type' => 'HowToStep', 'text' => 'Layer and bake.']]],
            ],
        ],
    ],
]))), [
    'name' => 'Lasagna',
    'ingredients' => ['1 lb noodles'],
    'steps' => "Sauce:\nSimmer.\nAssemble:\nLayer and bake.",
    'servings' => 6,
]);

// Steps as one string; no yield.
check('string steps', recipe_from_html($page('{"@type":"Recipe","name":"Toast","recipeIngredient":["1 slice bread"],"recipeInstructions":"Toast it.\nButter it."}')), [
    'name' => 'Toast',
    'ingredients' => ['1 slice bread'],
    'steps' => "Toast it.\nButter it.",
]);

// A quote escaped as HTML inside the JSON block.
check('html-escaped json', recipe_from_html($page('{&quot;@type&quot;:&quot;Recipe&quot;,&quot;name&quot;:&quot;Tea&quot;,&quot;recipeIngredient&quot;:[&quot;1 tea bag&quot;]}'))['name'] ?? null, 'Tea');

check('no recipe on the page', recipe_from_html('<html><script type="application/ld+json">{"@type":"WebPage"}</script></html>'), null);
check('no json-ld at all', recipe_from_html('<html><body>Just words</body></html>'), null);

// Only public http(s) addresses.
check('loopback', refused('http://127.0.0.1/recipe'), 'refused 400');
check('localhost', refused('http://localhost/recipe'), 'refused 400');
check('private network', refused('http://10.1.2.3/'), 'refused 400');
check('link-local (cloud metadata)', refused('http://169.254.169.254/latest/meta-data'), 'refused 400');
check('ipv6 loopback', refused('http://[::1]/'), 'refused 400');
check('not http', refused('ftp://example.com/x'), 'refused 400');
check('odd port', refused('https://example.com:8080/x'), 'refused 400');
check('credentials in the address', refused('https://user:pw@example.com/'), 'refused 400');
check('not an address', refused('banana bread'), 'refused 400');

echo $failures ? "\n$failures failed\n" : "\nall passed\n";
exit($failures ? 1 : 0);
