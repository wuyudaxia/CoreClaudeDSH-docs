// The Pagefind module the site's search dialog loads (src/search/ui.mjs): Pagefind's own, with
// search() filtered by ./filter.js. The index and Pagefind's files stay in ../pagefind/.
import * as pagefind from '../pagefind/pagefind.js'
import { search as filtered } from './filter.js'

export * from '../pagefind/pagefind.js'
export const search = (term, options) => filtered(pagefind, term, options)
