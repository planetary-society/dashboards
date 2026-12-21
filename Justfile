# NASA Data Dashboards — task runner. `just --list` to see recipes.

smi := "science-mission-impact"

# List recipes
default:
    @just --list

# Root test suite (gates the daily deploy)
test:
    npm test

# Static SEO bake for the cancellations dashboard
bake:
    node scripts/bake-seo.mjs

# Serve docs/ at http://localhost:8000 to review a page before it is published
serve port="8000":
    node scripts/serve.mjs {{port}}

# --- NASA Knowledge Generation Map (docs/knowledge-map) -----------------------

# Science Mission Impact's sync does this itself.
# Rebuild docs/data/knowledge-map from the published Science Mission Impact papers
km-data:
    node scripts/knowledge-map/build-data.mjs

# Refresh institutional points only when coordinates or the Census release change
km-locate boundaries:
    uv run --locked python scripts/knowledge-map/locate_sites.py "{{boundaries}}"

# --- Day of Action registrant dashboard (docs/day-of-action) ------------------

doa := "scripts/day-of-action"

# Install the build's dependencies (Google sign-in, XML parser)
doa-install:
    cd {{doa}} && npm ci --ignore-scripts

# Roster and build tests (the dependency-free ones run in `just test`)
doa-test:
    cd {{doa}} && npm test

# Add --sworn once the new Congress is seated and the dataset reflects it.
# Rebuild docs/day-of-action/members.csv from the Clerk of the House and the legislators dataset
doa-members *flags:
    node {{doa}}/fetch-members.mjs {{flags}}

# Needs GOOGLE_SERVICE_ACCOUNT_B64, DOA_SHEET_ID and DOA_BUILD_SECRET in a git-ignored .env.
# Real megasheet, read-only, written to a path of your choice (not the repo): prints only a status line and sheet warnings
doa-dry-run out:
    node --env-file=.env scripts/build-day-of-action.mjs --out {{out}}

# Sealed with a public development secret: never commit the output.
# Build an encrypted data file from the synthetic fixture, for local development only
doa-fixture out *flags:
    node scripts/build-day-of-action.mjs --fixture tests/fixtures/day-of-action-sheet.json --out {{out}} {{flags}}

# --- Science Mission Impact (docs/science-mission-impact) ---------------------

# Install the mini-site's dependencies
smi-install:
    cd {{smi}} && npm ci

# Whole pipeline: read-only preflight → thumbnails → package data → tests → preview → build → sync.
# Defaults to ../science-mission-citations/dist/fixed. Overrides name a dataset directory directly
# (relative paths resolve from science-mission-impact/). Then pass any of
# --skip-thumbs or --skip-build (skips the sync too).
smi-refresh raw_dir="" *flags:
    cd {{smi}} && SMI_RAW_DIR="{{raw_dir}}" npm run refresh -- {{flags}}

# Package the raw analysis output into the site's data files
smi-data raw_dir="":
    cd {{smi}} && SMI_RAW_DIR="{{raw_dir}}" npm run data

# Check source integrity and dashboard compatibility without writing output
smi-check raw_dir="":
    cd {{smi}} && SMI_RAW_DIR="{{raw_dir}}" npm run data -- --check

# Fetch and crop mission thumbnails (cached; --force to refetch)
smi-thumbs *args:
    cd {{smi}} && npm run thumbs -- {{args}}

# Packaging and pipeline tests
smi-test:
    cd {{smi}} && npm test

# Build the site and mirror it into docs/science-mission-impact (never touches dist/)
smi-build:
    cd {{smi}} && npm run build

# Dev server
smi-dev:
    cd {{smi}} && npm run dev
