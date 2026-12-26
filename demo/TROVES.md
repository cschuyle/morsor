# Demo troves

DRAFT, for you to edit. The canned troves a guest sees in morsor and, imported from it, in brdzai.
Made up: what *could* be in these troves, not what is. At most 24 items per trove.

The story: "I have lists all over the place. What do I have, what am I missing, what have I got
twice?" The headline: "Which films can I watch with Italian subtitles?"

## Where they live

In morsor's resources (`src/main/resources/demo/*.json`). They are the only troves of the demo instance
(`MORSOR_DEMO=true`), which has no production credentials and an in-memory database; not in S3, not
in the production database.

## Films

`video` items, as in the NAS scan: title, year, `imdbId`, `subtitles` (ISO 639-2 codes, the
film's own language first), and a made-up `location` (a shelf, or the store it was bought from).
The IMDb lists are `movie` items, shaped like moocho's IMDb troves.

| Trove (id)            | Name                       | Items |
|-----------------------|----------------------------|-------|
| `demo-dvds`           | DVDs                       | 20    |
| `demo-blurays`        | Blu-rays                   | 16    |
| `demo-streaming`      | Purchased streaming titles | 20    |
| `imdb-demo-watchlist` | IMDb: Watchlist            | 24    |
| `imdb-demo-favorites` | IMDb: Favorites            | 24    |

- Several subtitle languages per title, Italian on enough of them to make the headline worth asking;
  some foreign films.
- Overlap on purpose: watchlist films already owned (duplicates), favorites not owned (uniques), one
  film on both DVD and Blu-ray.

## Books

| Trove (id)              | Name              | Items |
|-------------------------|-------------------|-------|
| `amazon-demo-wish-list` | Amazon: Wish list | 20    |
| `demo-goodreads`        | Goodreads         | 24    |
| `demo-audible`          | Audible           | 20    |

- Title, author, language; Goodreads also its shelf (read, to-read).
- Well-known works in several languages (Alice, The Hobbit, Pinocchio), some audiobooks in Russian,
  Italian, Spanish.
- Overlap: a wish-list book already on Audible, a Goodreads to-read on the wish list.

## Little Prince, languages, vinyl

| Trove (id)           | Name                         | Items |
|----------------------|------------------------------|-------|
| `demo-little-prince` | The Little Prince collection | 69    |
| `demo-vinyl`         | Vinyl                        | 20    |

- Little Prince, over the cap on purpose: every continent and many scripts (Cyrillic, Greek,
  Armenian, Georgian, Hebrew, Arabic, Devanagari, Gujarati, Gurmukhi, Shahmukhi, Bengali, Tamil,
  Chinese traditional and simplified, Japanese, Hangul, Tibetan, Mongolian, Thai, Khmer, Ge'ez,
  Tifinagh), 14 Italian dialects and minority languages, and
  indigenous languages of the Americas, Africa, Asia, the Arctic and Oceania.
- Languages: subtitle codes show as names through the reference trove `iso639-languages`
  (`morsor.language.trove.id`), which every user and guest has; not a demo trove.

## brdzai

brdzai's guest gets a catalog imported from these troves only. Today it reads `imdb-*`, NAS-style
`video` troves and `amazon-*` lists; readers for the rest (DVDs, Blu-rays, streaming, Goodreads,
Audible) can come later.

## Images

| For           | Source                                                    | Credit (on the About page)                                                       |
|---------------|-----------------------------------------------------------|----------------------------------------------------------------------------------|
| Movie posters | TMDB, linked (`image.tmdb.org`, by TMDB id)               | TMDB logo and "This product uses the TMDB API but is not endorsed or certified by TMDB." |
| Book covers   | Open Library Covers API, linked (`covers.openlibrary.org`, by cover id or OLID, not ISBN) | "Book covers from Open Library." |
| Album art     | Cover Art Archive, linked (`coverartarchive.org`, by MusicBrainz release id) | "Album art from the Cover Art Archive." |
| Little Prince | The author's own photos of the copies, linked from the S3 bucket the fixtures use | none needed                                                   |

Separate from `fixtures/data`, which serves development and tests.
