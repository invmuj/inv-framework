# inv-organizations

The families, the police and the crews players found, plus the protection racket.

## Organizations

`data/organizations.json`:

- **Ladders**: Associate, Soldier, Capo (Crew boss in a crew), Consigliere, Underboss, Boss. `max`: 3 capos per family, 1 crew boss per crew, 1 of each of the top three.
- **Permissions**: small/medium jobs, carry the police envelope, recruit, start a racket, buy businesses, set the pad, approve big jobs, promote, declare war, Commission vote, see the treasury, plus `rackets.lean` (associates to capos) and `rackets.collect` (soldiers, capos, underboss).
- **Vinci, Falcone, Clemente**: Consigliere, Underboss and Boss are NPCs, shown by name in the member list.
- **EBPD**: Patrolman to Captain with law permissions.
- **Crews**: any player who belongs to nobody can `/org found <name>` and becomes its Crew boss (at most 20 crews).
- Members of an organization with `friendlyFire: false` share a game Team and can't hurt each other.
- Each organization has a treasury: money owner `org:<id>` (families and crews: dirty money; police: bank).

## Menu: M → Organization (or `/org`)

- **No organization** (hang-around): answer an invitation, or start a crew.
- **Members**: everyone with their rank, the NPC leaders included. Pick someone below you to make them another rank or drop them (Boss and Underboss: anyone below; a Capo or Crew boss: associates only, no promotions).
- **Invite someone nearby** (Soldier and up): within 5 m, belonging to nobody; they answer in their own menu within 2 minutes and join as Associate.
- **Rackets**: businesses paying the organization, envelopes waiting.
- **Treasury** (Capo and up), **What you may do**, **Leave** (a Crew boss hands over first, or disbands an empty crew).

Staff (`staff.orgs`): `/org set <player> <org> <rank>`, `/org remove <player>`, `/org list [org]`, `/org money <org>`.

## Protection racket

A business has a hidden box inside (`core.hitbox`). Shooting into it or throwing a Molotov at it frightens the owner; hits only count from close enough. Only members with `rackets.lean` frighten anyone ("Nobody pays a man with no family behind him"). When one organization's pressure reaches the business's resistance, the owner pays it: an envelope every period, collected in person at the counter (hold Left Alt, look at the counter) by a member with `rackets.collect`, paid into the treasury. Another organization can lean on him the same way and take him over; the old one is told. Fear fades over time.

### Racket editor (staff, `staff.rackets`)

`/racket` opens it: every business, nearest first, and as the last line **Add a new business here**. Adding asks for the name in a text box, then the price, with a suggestion by kind of place (diner $25, bar $40, garage $50, club $75, hotel $100) and the id it will be saved as. The editor then shows the box on your screen (`/boxes` turns on by itself) and changes it live:

- Name, Protection money (text boxes), Resistance (slider)
- Width, Depth, Height (0.5 m steps), Turn (5° steps)
- Move east/west, north/south, up/down (0.25 m steps from where the box was when you opened it), Centre it on me, Take me there
- Pays: nobody or an organization; Delete

Everything saves within half a second. The old commands still work: `/racket add <id> <dollars> <name>`, `size`, `resistance`, `give <org>`, `free`, `remove`, `info`, `list`.

`inv.config.json` `"rackets"`: `periodHours` (24), `maxEnvelopes` (2), `pressureFadePerHour` (25), `defaultResistance` (400). A pistol shot is roughly 25 to 50 pressure, a Molotov 150.

## Not yet

Kick-up splits, job payouts and heat, promotion checks, businesses that players own and upgrade, the police pad and raids, the Commission, crews growing into families.
