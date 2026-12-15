# Family plan: a recipe library shared across households

Status: done (Dec 2026). Steps 1–4 built: households, inviting one, family recipes, and two households end to end in CI (`e2e/sync.spec.ts`). Not yet built: "Leave the family" (decision 7), planned below.

Goal (owner request): family members in other homes, each with their own pantry, share
a recipe collection. Today the server holds exactly one household: everyone who signs
in shares one pantry, one list and one recipe book. So this needs households first.

## How it would work

- **Several households on this server** (pantry.jessegravenor.com). Each has its own
  pantry, list, locations, stores, staples and people, completely separate. Your data
  becomes household 1, unchanged.
- **A family is a group of households.** You start it, and invite other households
  into it with a one-time code, like inviting a person.
- **A new household joins with a code from you.** A family member opens the site, taps
  "I have a code", and the code starts a new household for them, with its own name and
  password. Nobody can create a household on your server without a code from someone
  in your family.
- **Sharing a recipe** is a switch on that recipe ("Share with family"), off by default.
- **A shared recipe arrives as an offer**, not an editable recipe: other households see
  it under "Shared with you", labelled with whose it is ("from the Smiths"), and can
  read it, check it against their pantry, and **Accept**, which copies it into their own
  library. Their copy is theirs to edit; the original is only ever edited by the
  household that shared it. Turning the switch off withdraws the offer, never anyone's
  accepted copy.
- **Each recipe is checked against your own pantry.** Ingredients in a family recipe
  are matched to your pantry by name (another household's links mean nothing in yours),
  so "Ready to make / Almost / Need more" and "Add missing to list" work as usual.
  Accepting makes your own copy, with your own links and edits.

## Decisions (owner, Dec 2026)

1. **What's shared:** a "Share with family" switch on each recipe.
2. **Editing:** a shared recipe can't be edited by the households it's shared with. They
   accept it, which copies it into their own library, and edit their copy if they like.
3. **Inviting households:** anyone in the family can invite another household.
4. **A new household starts with the sample data** (the same sample pantry new installs
   get), to delete or change as they go.
5. **Sign-in stays name + password.** Every person's name is unique across the whole
   site, so a name says which household. Nothing extra to type.
6. **Households are private.** Nobody sees another household's pantry, list, locations,
   stores or people; only recipes shared with the family cross over.
7. **Only a household can take itself out of the family.** It keeps its pantry and its
   accepted recipes; its shared recipes stop being offered. Nobody else can remove it.
8. **Instacart stays separate.** Its hand-off link opens in whatever Instacart account
   is signed in on that phone, so each household uses its own with nothing to link; one
   developer key on the server serves every household.

## Server changes

- `households` (id, name, family_id), `families` (id, name). `users.household_id`.
- Every synced record gets a `household_id`; every read and write is scoped to the
  signed-in household. Family recipes are readable by every household in the family.
- The sync stream stays one sequence; a pull returns only what the household may see.
- Invite codes gain a kind: "join this household" (today's), "start a household in
  this family".
- Tests (against real PHP + MySQL in CI): a household never sees another's pantry,
  list or private recipes; family recipes are visible to family only; removing a
  household from the family hides its recipes from the others.

## Steps (each ends with tests passing and the owner checking)

1. **Households on the server**: tables, scoping every route, moving today's data into
   household 1 without signing anyone out. Isolation tests.
2. **Starting a household with a code**: the code kind, the app's "Start your own
   pantry" flow, household name in Settings.
3. **Family recipes**: the "Share with family" switch, the "Shared with you" offers,
   matching against your own pantry, Accept (copy into your library).
4. **Two households end to end** in CI: one shares a recipe, the other sees the offer,
   checks it against its own pantry, and accepts it.

## Leave the family (decision 7)

Status: planned (Dec 2026), not built.

Decisions (owner, Dec 2026): a household can rejoin with a "join our family" code, and
Settings shows the other households' names ("In the family with: …").

Only a household can take itself out; nobody else can remove it.

### What the owner sees

- **Settings → More → Sync, under the household row:** a short line, "In the family
  with: Home, Sam’s apartment". These names are already shown on shared recipes ("from Home").
  Below it is a **Leave the family** button. It's hidden when no other household is in
  the family, because there's nothing to leave.
- **Anyone in the household can tap it** (everyone already manages people). A confirm
  sheet says what happens:
  - "Your recipes stop being offered to the other households, and theirs stop being
    offered to you."
  - "You keep your pantry, list, people and every recipe, including copies you've
    accepted. Copies they accepted from you stay theirs."
  - "To come back, someone in the family gives you a code."
  - The button reads **Leave the family**.
- **Afterwards:** the "Shared with you" section empties on this household's phones at
  their next sync. The other households lose this household's offers at their next sync.
  Nothing is deleted anywhere.
- **The Share with family switches keep their setting,** so rejoining brings the offers
  back without re-ticking each recipe. While the household is in no family, the switch
  is hidden, as it is for a phone not using sync.

### Coming back (rejoining)

- **A new code kind, "join our family":** anyone in a family can make one ("Invite a
  household" gains a choice: a new household, or one that already uses this site).
- **Using it:** someone in the outside household, already signed in, enters it under
  Settings → More → Sync → **Join a family**. Their household moves into the inviter's
  family, with its pantry and people unchanged.
- **It only moves a household between families.** It never merges pantries, and a code
  for a new household still only starts a new one.

### Server

- **No new tables.** Leaving gives the household a family of its own: `family_id =
  MAX(family_id) + 1`, inside a transaction. If household 1 leaves, the others stay
  together in family 1.
- **`POST /api/family/leave`:** returns 409 "Not in a family with anyone" when alone.
- **`GET /api/me`:** gains `household.family`, the other households' names (no ids
  needed).
- **The "join our family" code:** `invites.kind = 'family'`, with `POST /api/family/join
  {code}` (signed in). It moves the caller's household to the code's family. It's
  rate-limited like other codes, single use, and expires like the others.
- **Codes issued before leaving still work as issued.** A new-household code made by
  the leaver starts a household in the leaver's new family; one made by someone who
  stayed starts it in theirs.

### Steps (each ends with tests passing and the owner checking)

1. **Leave:** the endpoint, `/me` family names, the "In the family with" line, the
   Leave button and confirm sheet, and hiding the Share switch when alone.
   - Contract tests (fake and real PHP): after leaving, neither side sees the other's
     shared recipes; accepted copies remain on both sides; leaving alone is refused; a
     household of someone not signed in can't be moved.
2. **Rejoin:** the "join our family" code, Join a family in Settings, and contract tests
   (the code moves only the caller's household, single use, wrong codes count toward the
   limit).
3. **End to end in CI** (extends `e2e/sync.spec.ts`):
   - Sam's household leaves; the owner's offer disappears from Sam's phone and Sam's
     accepted copy stays.
   - The owner gives Sam a join code; the offer comes back.

## Not in this plan

- Shared shopping lists or pantries between households.
- Public sharing outside the family (links anyone can open).
