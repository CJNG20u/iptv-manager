# Contributing

Thanks for helping make IPTV Manager work worldwide. Please keep changes
focused, tested and compatible with existing installations.

## Development setup

```sh
npm ci
npm run lint
npm run test:frontend
npm run build

python3 -m venv .venv
. .venv/bin/activate
pip install -r backend/requirements.txt httpx==0.28.1
python -m unittest discover -s tests -v
```

The backend tests create temporary SQLite workspaces; they never use `/data`
or the production database. The browser scripts in `tests/*.browser.mjs` are
optional and require a running fixture server.

## Branch and review workflow

1. Branch from `feature/global-production-readiness` for follow-up work.
2. Never commit directly to `main` or merge unreviewed changes.
3. Keep commits logical and describe the user-visible effect.
4. Open a pull request against `main` with test evidence, screenshots for UI
   changes, and any known limitations.
5. Do not deploy production automatically from CI.

## Test expectations

Every change should keep these green:

- `npm run lint`
- `npm run test:frontend`
- `npm run build`
- `python -m unittest discover -s tests -v`
- `docker compose config --quiet`

Add a regression test for authentication, migrations, XMLTV parsing,
international time zones, playlist publication, or backup/restore when the
change touches those paths.

## International data

- Never hard-code a single country as the default catalog scope.
- Keep channel names, titles and search in Unicode; do not transliterate user
  data destructively.
- Treat provider timestamps as UTC-normalized instants and preserve provider
  offsets.
- Do not fabricate programmes when a source has no data.
- Add or update a fixture from at least one region outside North America when
  changing EPG matching.

## Code style

- Python: standard library, four-space indentation, no new runtime dependency
  without a strong reason.
- TypeScript/React: strict TypeScript, existing Tailwind patterns, no new UI
  framework.
- Keep Docker images non-root and avoid adding build tools to the runtime image.

## Licensing

By contributing you agree that your contribution is licensed under the MIT
license in `LICENSE`. Upstream IPTV-org and XMLTV attribution is documented in
the README.
