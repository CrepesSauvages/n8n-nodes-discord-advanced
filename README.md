# n8n-nodes-discord-advanced

A real-time Discord trigger and extra Discord actions (threads, forum posts) for self-hosted n8n. It uses n8n's built-in Discord bot credential and needs no public URL.

**Since n8n 3.0, you must set this environment variable, or n8n does not load the package:**

```
N8N_UNVERIFIED_PACKAGES_ENABLED=true
```

## Not verified by n8n, and why

The package reuses the built-in "Discord Bot API" credential (`discordBotApi`), so you do not enter your token a second time. n8n's verification rules do not allow that. The package is therefore not verified, and it will never be available on n8n Cloud.

## Installation

In n8n, open **Settings > Community Nodes**, choose **Install** and enter `n8n-nodes-discord-advanced`.

Tried with n8n 3.6.8. Requires Node.js 22.12 or newer.

## Bot setup

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application and its bot. A bot used by n8n only is recommended.
2. Invite the bot to your server with the `bot` scope and the permissions below.
3. If the trigger must read the text of messages, enable **Bot > Privileged Gateway Intents > Message Content Intent**. It is needed by default: **Read Message Content** is on. If Discord has verified your application, it must also approve this intent.
4. Leave **Interactions Endpoint URL** empty. It has no effect in 0.1.0, but the planned buttons and commands will need it empty.
5. In n8n, create a **Discord Bot API** credential with the bot token.

Buttons and slash commands are planned for 0.2.0.

## Permissions

The bot needs **View Channel** on every channel it listens to or acts on. In voice and stage channels, also give it **Connect**: denying it there implicitly denies other permissions.

**Intents.** The trigger requests Guilds, Guild Messages and Guild Message Reactions, which need no setup. It also requests Message Content, a privileged intent, only for **Message Created** with **Read Message Content** on. The action node uses no intent.

| Function | Other permissions |
| --- | --- |
| Trigger: messages and reactions | —. A private thread also needs the bot to be a member, or **Manage Threads** |
| Trigger: Thread Created | —. A private thread needs **Manage Threads**: adding the bot to an existing thread does not start the workflow |
| Message > Send | **Send Messages**; in a thread, **Send Messages in Threads** |
| Message > Send, as a reply | Also **Read Message History** |
| Message > Send, Thread > Create Forum Post | **Mention Everyone** to notify `@everyone`, `@here` or a role that is not mentionable |
| Message > Edit | —. Only the bot's own messages can be edited |
| Message > Remove Reaction | —. Only the bot's own reaction is removed |
| Thread > Create, from a message | **Create Public Threads** |
| Thread > Create, from the channel | **Create Public Threads** or **Create Private Threads**, according to **Thread Type** |
| Thread > Create Forum Post | **Send Messages**; **Manage Threads** for tags reserved to moderators |
| Thread > Update: **Archived** to false only, thread not locked | **Send Messages in Threads** |
| Thread > Update: Name, Auto-Archive After, or **Archived** to true | **Send Messages in Threads** and **Manage Threads**. Discord's thread guide exempts the creator of an unlocked thread from **Manage Threads** |
| Thread > Update: Locked, or any change to a locked thread | **Manage Threads**. Reopening a locked thread (**Archived** to false) also needs **Send Messages in Threads** |
| Thread > List Active | — |

A dash means that Discord's documentation states no other permission.

## Discord Advanced Trigger

| Event | Starts when |
| --- | --- |
| **Message Created** | a message is posted in a channel or thread |
| **Reaction Added** | someone adds a reaction to a message |
| **Reaction Removed** | a reaction is removed from a message |
| **Thread Created** | a new thread or forum post is created. Adding the bot to an existing thread does not count |

The output is the event data as Discord sends it. Messages and reactions from a thread also get `parent_channel_id`.

| Setting | Events | Effect |
| --- | --- | --- |
| **Server Name or ID** | all | One server, or **All Servers**. Required |
| **Channel Names or IDs** | all | Empty means every channel. For Thread Created, these are the parent channels. With **All Servers** the list is empty: give the IDs with an expression |
| **Include Threads** | messages, reactions | Also listen to the threads of the chosen channels (on by default). Keep it on for a forum channel. Without a chosen channel, threads are always included |
| **Ignore Bots** | Message Created, Reaction Added | Ignore other bots; for messages, webhooks too (on by default). Off, a workflow that answers through a webhook in the same channel triggers itself again |
| **Include System Messages** | Message Created | Also receive joins, pins and so on (off by default) |
| **Read Message Content** | Message Created | Receive text, attachments and embeds (on by default) |
| **Message Pattern** | Message Created | Regular expression the text must match, also as `/pattern/flags`. Shown when content is read |
| **Emoji** | reactions | The emoji itself, or the name or ID of a server emoji. Shortcodes such as `:thumbsup:` do not work for standard emojis, and a skin tone is a different emoji. Empty means any |

## Discord Advanced

| Resource > Operation | What it does |
| --- | --- |
| **Message > Send** | Sends text and embeds to a channel or thread, optionally as a reply |
| **Message > Edit** | Changes the text or embeds of a message of the bot |
| **Message > Remove Reaction** | Removes the bot's own reaction |
| **Thread > Create** | Opens a thread from a message, or on its own in a channel (public or private) |
| **Thread > Create Forum Post** | Creates a post in a forum or media channel, with optional tags |
| **Thread > Update** | Changes **Name**, **Archived**, **Locked** or **Auto-Archive After**. An archived thread can only be changed if the same update sets **Archived** to false |
| **Thread > List Active** | Returns the active threads of a server, or of one channel, one item each |

**Allowed Mentions** is set to **Users** by default: `@everyone`, `@here` and role mentions written in the text notify nobody unless you allow them.

## Example: one thread per message

Import [`examples/thread-per-message.json`](https://github.com/CrepesSauvages/n8n-nodes-discord-advanced/blob/main/examples/thread-per-message.json). The trigger receives each new message, and **Thread > Create** opens a thread under it, named after the beginning of the text.

Choose the credential in both nodes, then the server and at least one text or announcement channel in the trigger. Without a chosen channel, messages posted in threads also start the workflow, and Discord cannot open a thread inside a thread.

## Limits

**Events**

- Events are lost while n8n is stopped, when Discord refuses to resume the session, and occasionally without a known reason. After an outage longer than Discord keeps the session, the events of the outage are lost. In one test, two minutes offline was enough for Discord to refuse to resume the session; this is not a guaranteed duration. For critical uses, also read the channel from time to time.
- The bot's own messages, reactions and threads are always ignored, even with **Ignore Bots** off. A workflow does not react to what another workflow of the same bot posts.
- Discord does not say whether a removed reaction came from a bot, so **Reaction Removed** has no **Ignore Bots**. **Thread Created** has none either.
- Direct messages are not handled.
- The trigger receives nothing from a private thread unless the bot is a member or has **Manage Threads**. For **Thread Created**, it needs **Manage Threads**.
- Turning **Read Message Content** off avoids requiring the intent; it does not hide the text. Text still arrives when the message mentions the bot, or when another workflow of the same bot asks, or has asked, for content and the connection is still open.
- **Message Pattern** runs on text written by any member. A pattern with nested repetitions, such as `(a+)+$`, can freeze n8n. Keep patterns simple.
- A manual test run while the workflow is published starts both on the same event: two replies for example. Unpublish first.
- A manual test stops after 10 minutes without a matching event.

**Connection**

- Each n8n process keeps one Discord connection per bot, shared by its workflows. In queue mode, a test run by another process opens a second one.
- Publishing or testing the first workflow that reads content reopens the shared connection: events can be lost at that moment.
- Discord allows 1000 session starts per 24 hours per bot and resets the token beyond that. The package stops starting sessions before the limit. Other programs using the same token spend the same quota.
- No sharding, which Discord requires from 2500 servers.
- Restart n8n if a package update asks you to.

**Lists**

- The server list shows the first 200 servers, and **From List** channel search covers the first 25 servers. Beyond that, enter the ID.

## Security

- The token stays in n8n's "Discord Bot API" credential. The package sends it only to Discord: the API at `discord.com` and the Gateway address that Discord returns.
- The package does not write the token to logs, error messages or node output.
- Its logs can contain channel, workflow and node IDs and error details, but no message text.
- Message content is part of the trigger output, so n8n stores it with the execution according to your settings.
- No runtime dependencies.

## Contributing and license

See [CONTRIBUTING.md](https://github.com/CrepesSauvages/n8n-nodes-discord-advanced/blob/main/CONTRIBUTING.md). [MIT](LICENSE).
