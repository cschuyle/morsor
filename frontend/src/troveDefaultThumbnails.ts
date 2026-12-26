// Per-trove default thumbnails, used as a fallback in list/gallery view when an item has no
// thumbnail of its own. Chosen by heuristics on the trove id (the stable identifier used
// throughout the app), not its name.
const ICON = {
  audiobooks: '/icons/tabler/headphones.svg',
  book: '/icons/tabler/book.svg',
  discInBox: '/icons/tabler/package.svg',
  ebook: '/icons/tabler/book-2.svg',
  filmClapperboard: '/icons/troves/film-clapperboard.svg',
  globe: '/icons/troves/globe.svg',
  globe2: '/icons/tabler/world-1565c0.svg',
  goodreads: '/icons/simple-icons/goodreads.svg',
  imdbLogo: '/icons/simple-icons/imdb.svg',
  inkwell: '/icons/troves/inkwell.svg',
  kanopyLogo: '/icons/tabler/device-tv.svg',
  kindle: '/icons/tabler/device-tablet.svg',
  languageLessons: '/icons/tabler/language.svg',
  musicNote: '/icons/troves/music-note.svg',
  netflix: '/icons/simple-icons/netflix.svg',
  opticalDisk: '/icons/tabler/disc.svg',
  oreilly: '/icons/simple-icons/oreilly.svg',
  pdf: '/icons/tabler/file-type-pdf.svg',
  podcast: '/icons/simple-icons/applepodcasts.svg',
  redVideoCamera: '/icons/tabler/video-d32f2f.svg',
  rose: '/icons/troves/rose.svg',
  shoppingBag: '/icons/troves/shopping-bag.svg',
  spotifyLogo: '/icons/simple-icons/spotify.svg',
  videoCameraRecording: '/icons/tabler/movie-d32f2f.svg',
  vinylIcon: '/icons/tabler/vinyl.svg',
} as const

// Checked in order against the trove id, case-insensitive; the first match wins.
// null: no default thumbnail.
const RULES: ReadonlyArray<readonly [RegExp, string | null]> = [
  [/^test-/i, null],
  [/ebooks$/i, null],
  [/pdf/i, ICON.pdf],
  [/curated-books/i, ICON.ebook],
  [/series/i, ICON.filmClapperboard],
  [/synology/i, ICON.videoCameraRecording],
  [/netflix/i, ICON.netflix],
  [/imdb-titles/i, ICON.redVideoCamera],
  [/^imdb-/i, ICON.imdbLogo],
  [/^amazon-/i, ICON.shoppingBag],
  [/tintenfass/i, ICON.inkwell],
  [/^little-prince$/i, ICON.rose],
  [/spotify/i, ICON.spotifyLogo],
  [/kanopy/i, ICON.kanopyLogo],
  [/goodreads/i, ICON.goodreads],
  [/kindle/i, ICON.kindle],
  [/audible/i, ICON.audiobooks],
  [/oreilly/i, ICON.oreilly],
  [/podcast/i, ICON.podcast],
  [/vinyl/i, ICON.vinylIcon],
  [/^dvds$/i, ICON.opticalDisk],
  [/language-lessons/i, ICON.languageLessons],
  [/^books$|manning/i, ICON.book],
  [/music/i, ICON.musicNote],
  [/namecheap|porkbun|afternic|101domain/i, ICON.globe],
  [/travel/i, ICON.globe2],
  [/hard-to-get/i, ICON.discInBox],
  [/movie|dvd/i, ICON.redVideoCamera],
]

/** Icon for items of this trove that have no thumbnail of their own, if it has one. */
export function troveDefaultThumbnail(troveId: string): string | undefined {
  const rule = RULES.find(([pattern]) => pattern.test(troveId))
  return rule?.[1] ?? undefined
}
