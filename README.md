# Kino Podcast, a Kino plugin

Podcasts from all over the world for [Kino](https://github.com/kinotvapp/kino-light): search any show, follow the ones you
like and build your own queue (version 1.0.4, SDK `apiVersion` 35). Shows are found in Apple's open podcast directory
(iTunes Search API and the country Top charts) and every episode is read from the show's **own RSS feed**. One manifest,
one JavaScript file, no build step. Kino Podcast plays the publisher's audio **as is**: it never proxies, re-broadcasts,
caches or records audio.

Apple's directory is only the source of search results and charts; this plugin is independent and not endorsed by or
affiliated with Apple.

## Sources, and why not Zeno

| Source | Used for |
| --- | --- |
| iTunes Search / lookup (`itunes.apple.com`) | Searching shows and finding a show's feed address. |
| Apple Marketing Tools charts (`rss.marketingtools.apple.com`) | The Top of the country. `rss.applemarketingtools.com` is only declared: it redirects to `rss.marketingtools.apple.com`, which is the host that is asked. |
| Each show's RSS feed | Episodes, durations, covers and the audio address. |

Zeno was left out on purpose: its terms limit use to personal use and forbid automated use and retransmission, which a
plugin that many people use cannot respect. Kino Podcast only talks to open directories and to the feeds the publishers
themselves put on the web.

## Permissions

Two red permissions at install:

- `"fetchHosts": "any"`: every show hosts its feed on its own server, so Kino must let the plugin read any publisher's RSS
  over `https`.
- `"streamHosts": "any"`: every episode's audio comes from its publisher's host, so the player must be allowed to open it.

`hosts` itself is only `itunes.apple.com`, the two Apple chart hosts and `*.mzstatic.com` (covers).

## What it does

| Capability / export | How |
| --- | --- |
| `screen` | Its own immersive screen (below). |
| `search`, `home`, `browse`, `episodes`, `resolve` | Shows by name for Kino's search, Home rows with the country Top, "Ver más" pages. `episodes` lists a show's 30 newest episodes; `resolve` returns the episode's audio with its MIME type. |
| `queue` | `upNext` feeds Kino's queue from Mi cola and, with `autoplay`, from new episodes of what you follow. `playerEvent` keeps the history and takes listened episodes off Mi cola. |
| `progress` | Remembers how far you got in each episode. |

### The screen

- **Mi cola** (first tab): on a phone, a card invites you once to add Kino Podcast to the Android home screen ("Agregar" or
  "Ahora no", never on TV). Then **Sigue escuchando** (the episode in progress, with its progress bar), **A continuación**
  (the queue, with an edit mode to reorder and remove) and **Para agregar** (suggestions).
  On first run (empty queue, nothing followed) a **Para empezar** block adds the country Top (9 covers) and category chips that open Buscar.
- **Siguiendo**: the shows you follow (tap one to open it; there you can stop following). The home (Mi cola) also lists «Nuevos de lo que sigues»: the latest episodes of what you follow.
- **Buscar**: search by show name, with the country **Top** below.
  A country chip (here and in **Para empezar**) opens a menu to switch country in place: it lists every Apple Podcasts storefront with a Top (175), saves the `country` setting when the country is one of its options (else keeps it in `kino.storage` with the setting on Automatic), reloads the Top and re-runs the active search.
- **Podcast page**: cover, name, author and episodes, with the **Seguir** button (once followed it reads **Siguiendo**; tap
  it to unfollow), and buttons to play or add to Mi cola. Following needs the show's feed address: if the directory cannot
  give it, you get a message and nothing is saved.
- On TV the tabs go on top.

### Mi cola, follows and progress

- **Mi cola** is your own list (50 episodes at most). Tapping an episode in it starts playing and hands Kino's queue what
  comes next, so the player's next/previous work as expected.
- A **listened episode leaves Mi cola** when Kino moves on from it (the previous track of Kino's own queue history; starting
  a fresh queue never drops the last one you played), or when it is about 95% done. This runs in `playerEvent`
  (`trackChanged`, with the position when the player is visible).
- When the queue ends and the `autoplay` setting is on, it keeps going with new episodes of the shows you follow; off, it
  stops.
- **Progress limit:** Kino reports the position only while the player is visible, so **Sigue escuchando** shows a
  progress bar only for what played with the player on screen. Audio that ran with the screen off or the player closed is
  remembered as started, without a bar.

## Episode numbers

Kino saves positions and watched marks by season and episode number, so the numbers must not move when a new episode
appears. If the feed gives `<itunes:episode>` (and `<itunes:season>`, 1 when missing) they are used. Otherwise the season is
the year of the publication date (last three digits: Kino's seasons end at 999, so 2026 is season 26) and the number is
the day of the year x 10 plus the place among that day's episodes (by episode key, 0 to 9). An episode with no date gets
season 0 (Kino shows it as 1) and a number from its key.

## Follows and feeds

A followed show keeps its feed address, so it never needs an iTunes lookup to refresh. When storage trims the feed cache,
the feeds of followed shows go last, so browsing other shows does not evict them; with more than 20 follows the oldest
ones are re-read on the next open (12 are checked per open, rotating).

## Limits

- iTunes allows about 20 requests per minute, so it is asked only when you search or open a show, never once per followed
  show, and answers are cached (searches, lookups, the Top for 6 h).
- A feed is read up to 400 KB, and only its 30 newest episodes are kept (cached 30 min).
- When the screen opens, at most 12 followed feeds are refreshed, 4 at a time, and no new one starts after about 10 s (Kino
  cuts a call at 20 s). With more follows, each open checks other ones. A broken feed is skipped without breaking the rest.

## Settings

| Setting | What it does |
| --- | --- |
| País (`country`) | Automatic (the country of Kino's language) or one of CO, MX, AR, ES, CL, PE, VE, EC, US, BR, UY, BO, PY, CR, DO, GT, PA, SV, HN (a select holds 20 options): it sets the Top and the search store. The other 156 countries are chosen from the screen's country chip. |
| Seguir con episodios nuevos (`autoplay`) | On by default. Off: playback stops when Mi cola ends. |

## Storage

`kino.storage` keys: `pin1` (the home-screen invitation was answered), `q1` (Mi cola, at most 50), `fol1` (followed shows,
at most 100), `seen1` (the date of the last episode seen of each followed show), `hist1` (last 30 listened, with the
position when known), `sess1` (the playback session `upNext` follows) and the caches `feed:<show id>` (at most 20),
`top1:` (3), `it1:` (8) and `lk1:` (40). When storage is full the caches give way first; Mi cola, follows, history and
the session never do.

## What it does not do

| Not here | Why |
| --- | --- |
| Notifications of new episodes | Background checks and notifications are out of 1.0. |
| Downloads or offline listening | The audio is the publisher's; it is only streamed. |
| Transcripts | Not in the feeds this plugin reads. |
| ClaudIA / AI | Out of scope for 1.0.0. |
| OPML import or export | Left for later. |
| Queue sync across devices | Mi cola lives in each device's storage. |
| Zeno and private or paid feeds | See above; feeds that need a login or token are not supported. |

## Develop and test

Kino's kit is the `sdk/` folder.

```
node --test test/*.test.mjs                        # behaviour with fake iTunes and fake feeds
node sdk/validate.mjs .                            # the manifest, as Kino checks it
node sdk/run.mjs . search "radio ambulante"        # one call against the real iTunes
node sdk/run.mjs . episodes pod:<collection id>
node sdk/run.mjs . resolve ep:<collection id>:<episode id>
node sdk/run.mjs --config country=CO . screenEvent tab search
node test/make-icon.mjs                            # regenerates icon.png
```

## Install

In Kino, Ajustes > Plugins, type `kinotvapp/kino-plugin-podcasts` (once the repository is published).

## License and credits

The code is MIT (see `LICENSE`). Search results and charts come from Apple's podcast directory; episodes, covers and
audio belong to each podcast's publisher.
