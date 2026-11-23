<?php
declare(strict_types=1);

// Reading a recipe from a web page (owner request). Most recipe sites embed a
// schema.org Recipe as JSON-LD for search engines; that's what's read here. The page
// is fetched by the server because a browser app can't read other sites.

const IMPORT_TIMEOUT_S = 10;
const IMPORT_MAX_BYTES = 3 * 1024 * 1024;
const IMPORT_MAX_REDIRECTS = 3;

/** POST /recipes/import { url } -> { name, ingredients[], steps, servings?, sourceUrl } */
function recipe_import(array $body): array
{
    $url = is_string($body['url'] ?? null) ? trim($body['url']) : '';
    $html = import_fetch($url);
    $recipe = recipe_from_html($html);
    if ($recipe === null) {
        throw new HttpError(422, 'No recipe found on that page. Some sites don’t include one in a form that can be read; type it in instead.');
    }
    return $recipe + ['sourceUrl' => $url];
}

/**
 * Only public http(s) addresses: never the host's own network (a fetch-anything
 * endpoint must not reach internal machines). Checked again after every redirect.
 */
function import_check_url(string $url): string
{
    $parts = parse_url($url);
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    $host = (string) ($parts['host'] ?? '');
    if (!in_array($scheme, ['http', 'https'], true) || $host === '' || isset($parts['user']) || isset($parts['pass'])) {
        throw new HttpError(400, 'That doesn’t look like a web address (it should start with https://).');
    }
    $port = $parts['port'] ?? null;
    if ($port !== null && !in_array((int) $port, [80, 443], true)) {
        throw new HttpError(400, 'That web address can’t be read.');
    }
    $ips = filter_var($host, FILTER_VALIDATE_IP) ? [$host] : (gethostbynamel($host) ?: []);
    $v6 = @dns_get_record($host, DNS_AAAA) ?: [];
    foreach ($v6 as $r) {
        if (isset($r['ipv6'])) {
            $ips[] = $r['ipv6'];
        }
    }
    if (!$ips) {
        throw new HttpError(400, 'Couldn’t find that website. Check the address.');
    }
    foreach ($ips as $ip) {
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) {
            throw new HttpError(400, 'That web address can’t be read.');
        }
    }
    // The fetch connects to exactly this checked address, so a second DNS answer
    // can't swap in a private one.
    $ip = $ips[0];
    $p = (int) ($port ?? ($scheme === 'https' ? 443 : 80));
    return "$host:$p:" . (str_contains($ip, ':') ? "[$ip]" : $ip);
}

function import_fetch(string $url): string
{
    if (!function_exists('curl_init')) {
        throw new HttpError(501, 'Reading web pages isn’t available on this server.');
    }
    for ($hop = 0; $hop <= IMPORT_MAX_REDIRECTS; $hop++) {
        $pin = import_check_url($url);
        $body = '';
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RESOLVE => [$pin],
            CURLOPT_FOLLOWLOCATION => false, // redirects are followed below, each one checked
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => IMPORT_TIMEOUT_S,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_USERAGENT => 'Mozilla/5.0 (compatible; PantryRecipeImport/1.0)',
            CURLOPT_HTTPHEADER => ['Accept: text/html,application/xhtml+xml'],
            CURLOPT_ENCODING => '',
            CURLOPT_HEADER => false,
            CURLOPT_WRITEFUNCTION => static function ($ch, string $chunk) use (&$body): int {
                $body .= $chunk;
                return strlen($body) > IMPORT_MAX_BYTES ? 0 : strlen($chunk); // 0 stops the transfer
            },
        ]);
        $ok = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $next = (string) curl_getinfo($ch, CURLINFO_REDIRECT_URL);
        $error = curl_errno($ch);
        curl_close($ch);
        if ($status >= 300 && $status < 400 && $next !== '') {
            $url = $next;
            continue;
        }
        if ($ok === false && $error !== CURLE_WRITE_ERROR) {
            throw new HttpError(502, 'Couldn’t read that page. Check the address, or try again later.');
        }
        if ($status < 200 || $status >= 300) {
            throw new HttpError(502, "That page couldn’t be opened (error $status).");
        }
        return $body;
    }
    throw new HttpError(502, 'That page redirects too many times.');
}

/** The first schema.org Recipe in the page's JSON-LD, tidied for the app. Pure. */
function recipe_from_html(string $html): ?array
{
    if (!preg_match_all('#<script[^>]+type=["\']?application/ld\+json["\']?[^>]*>(.*?)</script>#is', $html, $m)) {
        return null;
    }
    foreach ($m[1] as $json) {
        $data = json_decode(trim($json), true);
        if (!is_array($data)) {
            // Some sites escape the JSON as HTML.
            $data = json_decode(html_entity_decode(trim($json), ENT_QUOTES | ENT_HTML5, 'UTF-8'), true);
        }
        $recipe = is_array($data) ? find_recipe($data) : null;
        if ($recipe !== null) {
            return tidy_recipe($recipe);
        }
    }
    return null;
}

function find_recipe(array $node): ?array
{
    $type = $node['@type'] ?? null;
    if ($type === 'Recipe' || (is_array($type) && in_array('Recipe', $type, true))) {
        return $node;
    }
    foreach (['@graph', 'mainEntity', 'itemListElement'] as $k) {
        if (isset($node[$k]) && is_array($node[$k])) {
            $found = find_recipe($node[$k]);
            if ($found !== null) {
                return $found;
            }
        }
    }
    if (array_is_list($node)) {
        foreach ($node as $item) {
            if (is_array($item) && ($found = find_recipe($item)) !== null) {
                return $found;
            }
        }
    }
    return null;
}

function clean_text(mixed $s): string
{
    if (!is_string($s)) {
        return '';
    }
    $t = html_entity_decode(strip_tags($s), ENT_QUOTES | ENT_HTML5, 'UTF-8');
    return trim(preg_replace('/\s+/u', ' ', $t) ?? '');
}

/** Steps can be a string, HowToStep objects, or HowToSection groups of them. */
function steps_text(mixed $steps): array
{
    if (is_string($steps)) {
        return array_values(array_filter(array_map('clean_text', preg_split('/\r?\n+/', $steps) ?: [])));
    }
    if (!is_array($steps)) {
        return [];
    }
    if (isset($steps['@type']) || isset($steps['text']) || isset($steps['itemListElement'])) {
        $steps = [$steps];
    }
    $out = [];
    foreach ($steps as $s) {
        if (is_string($s)) {
            $out[] = clean_text($s);
        } elseif (is_array($s) && isset($s['itemListElement'])) {
            $name = clean_text($s['name'] ?? '');
            if ($name !== '') {
                $out[] = "$name:";
            }
            array_push($out, ...steps_text($s['itemListElement']));
        } elseif (is_array($s)) {
            $out[] = clean_text($s['text'] ?? ($s['name'] ?? ''));
        }
    }
    return array_values(array_filter($out, fn ($x) => $x !== ''));
}

function tidy_recipe(array $r): array
{
    $ingredients = $r['recipeIngredient'] ?? ($r['ingredients'] ?? []);
    $ingredients = array_values(array_filter(array_map('clean_text', is_array($ingredients) ? $ingredients : [$ingredients])));
    $steps = steps_text($r['recipeInstructions'] ?? []);
    $yield = $r['recipeYield'] ?? null;
    if (is_array($yield)) {
        $yield = $yield[0] ?? null;
    }
    $servings = null;
    if ((is_string($yield) || is_int($yield) || is_float($yield)) && preg_match('/\d+/', (string) $yield, $n)) {
        $servings = (int) $n[0];
    }
    $out = [
        'name' => clean_text($r['name'] ?? '') ?: 'Untitled recipe',
        'ingredients' => array_slice($ingredients, 0, 100),
        'steps' => implode("\n", array_slice($steps, 0, 100)),
    ];
    if ($servings !== null && $servings > 0 && $servings < 1000) {
        $out['servings'] = $servings;
    }
    return $out;
}
