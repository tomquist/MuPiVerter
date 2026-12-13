// Prints the NG schema statements as JSON (used by tools/ngsim to create a "live" NG database).
import { MIGRATIONS, POST_MIGRATION, PRELUDE } from '../src/ng-schema-data.ts'

process.stdout.write(JSON.stringify({ prelude: PRELUDE, migrations: MIGRATIONS, post: POST_MIGRATION }))
