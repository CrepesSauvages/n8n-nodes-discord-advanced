# Contributing

## Setup

Node.js 24 or newer.

```sh
npm ci --ignore-scripts
```

Keep `--ignore-scripts`: a lint dependency (`eslint-plugin-n8n-nodes-base`) runs `npx only-allow pnpm` during installation.

Before a pull request:

```sh
npm test
npm run typecheck
npm run build
npm run lint
```

Tests use no network.

## Try it in n8n

Test the packed package (replace `X.Y.Z` with its version) in a local n8n, with a test bot on a test server, never a bot used in production.

```sh
docker run -d --name n8n-dev -p 127.0.0.1:5678:5678 -v n8n_dev:/home/node/.n8n -e N8N_UNVERIFIED_PACKAGES_ENABLED=true docker.n8n.io/n8nio/n8n:3.6.8
npm run build && npm pack
docker cp n8n-nodes-discord-advanced-X.Y.Z.tgz n8n-dev:/tmp/dda.tgz
docker exec n8n-dev sh -c 'mkdir -p ~/.n8n/nodes && cd ~/.n8n/nodes && npm install --legacy-peer-deps --ignore-scripts --no-audit --no-fund /tmp/dda.tgz'
docker restart n8n-dev
```

With Git Bash on Windows, prefix the `docker cp` and `docker exec` commands with `MSYS_NO_PATHCONV=1`.

## Add a trigger event

1. Add the name to `EventName` in `nodes/DiscordAdvancedTrigger/settings.ts`.
2. Add an entry to `EVENTS` in `events.ts`: label, description, Discord dispatch name, `dedupeKey`, `accepts` and, if needed, `output`. The **Event** list is built from it.
3. In `properties.ts`, add the event to the `showFor(...)` of the settings that apply to it.
4. If Discord requires another intent, add it to `Intent` in `nodes/shared/constants.ts` and to `BASE_INTENTS` in `gateway/Hub.ts`.
5. Check `filters.ts`: it drops events without `guild_id` and reads `channel_id` for every event except `threadCreated`.

## Add an action resource

1. Create `nodes/DiscordAdvanced/resources/<name>.ts` exporting a `Resource`: `name`, `properties` and `operations`. Restrict each property with `displayOptions` on `resource` and `operation`.
2. Add it to the `resources` array in `DiscordAdvanced.node.ts`. The **Resource** and **Operation** lists are built from it: labels come from the camelCase names, and the first operation is the default.
3. A new list loaded from Discord must also be declared in `methods` of the node.

## Project rules

- No runtime dependency. Import `discord-api-types` with `import type` only.
- Everything in English: code, comments, test names (`should …`), UI text, errors and commit messages (`type: description`).
- Never put the token or message text in an error or a log.
- Add tests with your code.

## Release

Do not run `npm run release` on your machine: it would rewrite `CHANGELOG.md` from the commits. Instead:

1. Write the entry in `CHANGELOG.md`, with its date.
2. `npm version X.Y.Z --no-git-tag-version`. It fails if `package.json` already holds that version: skip this step then.
3. Commit.
4. Tag without a "v" and push: `git tag X.Y.Z && git push origin main X.Y.Z`

GitHub Actions publishes to npm through [trusted publishing](https://docs.npmjs.com/trusted-publishers), without a token. Do not rename `publish.yml`: npm checks the file name.
