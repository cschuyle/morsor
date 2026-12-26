// Per-trove default thumbnails, used as a fallback in list/gallery view when an item has no
// thumbnail of its own. Chosen by heuristics on the trove id (the stable identifier used
// throughout the app), not its name.
const ICON = {
  audiobooks: '/audioboon-icon.png',
  book: '/book.svg',
  discInBox: '/disc-in-box.jpg',
  ebook: '/icon-ebook.png',
  filmClapperboard: '/icons/troves/film-clapperboard.svg',
  globe: '/icons/troves/globe.svg',
  globe2: '/globe-png-39519.png',
  goodreads: '/goodreads-logo-mark-circular-28283.svg',
  imdbLogo: '/png-transparent-imdb-icon.png',
  inkwell: '/icons/troves/inkwell.svg',
  kanopyLogo: '/kanopy2-icon.png',
  kindle: '/kindle-icon-2.png',
  languageLessons: '/language-lessons-icon.png',
  musicNote: '/icons/troves/music-note.svg',
  netflix: '/netflix-icon.png',
  opticalDisk: '/optical-disk-icon.png',
  oreilly: '/oreilly.webp',
  pdf: '/pdf.svg',
  podcast: '/podcast-7477531_1280.png',
  redVideoCamera: '/red-video-camera-13707.svg',
  rose: '/icons/troves/rose.svg',
  shoppingBag: '/icons/troves/shopping-bag.svg',
  spotifyLogo: '/spotify-logo-5426.svg',
  videoCameraRecording: '/video-camera-recording-13718.svg',
  vinylIcon: '/vinyl-icon.png',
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
