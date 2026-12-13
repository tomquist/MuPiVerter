// zip.js, configured once for the page, the CLI and the tests. The "native" build uses the browser's own
// CompressionStream; web workers stay off so entries can be streamed from one archive into the other.
import * as zip from '@zip.js/zip.js/index-native.js'

zip.configure({ useWebWorkers: false })

export { zip }
export type { Entry, FileEntry } from '@zip.js/zip.js'
