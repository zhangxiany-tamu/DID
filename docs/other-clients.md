# Using did-analysis outside Claude Code

The toolkit has three parts. The `did-analysis` skill (`skill/`) is a folder of Markdown
guides with a `SKILL.md`, in the [Agent Skills](https://agentskills.io/specification)
format. The `did-mcp` server is a stdio MCP server that runs the analysis in R and gives
the agent its `did_*` tools. The `did-pipeline` workflow is a Claude Code dynamic workflow.
This page shows how to set up the skill and the server in OpenAI Codex, Cursor,
Antigravity CLI, Gemini CLI, VS Code with GitHub Copilot, and Claude Desktop.

Only Claude Code is tested by this repository. The setups below come from each vendor's
documentation, checked on 2026-12-09, and each section links the pages it follows.
Several of those pages changed recently, so check them if a step does not match what you
see. If you try a setup, please report what worked or failed as a
[GitHub issue](https://github.com/zhangxiany-tamu/DID/issues).

## Contents

- [What works where](#what-works-where)
- [Before you start](#before-you-start)
- [Link the skill once](#link-the-skill-once)
- [Check the setup](#check-the-setup)
- [OpenAI Codex](#openai-codex)
- [Cursor (now Grok Build)](#cursor-now-grok-build)
- [Antigravity CLI](#antigravity-cli)
- [Gemini CLI](#gemini-cli)
- [VS Code with GitHub Copilot](#vs-code-with-github-copilot)
- [Claude Desktop](#claude-desktop)
- [The did-pipeline workflow](#the-did-pipeline-workflow)
- [If it does not work](#if-it-does-not-work)

## What works where

| Client | `did-mcp` server | `did-analysis` skill | `did-pipeline` workflow |
|---|---|---|---|
| Claude Code (see the [README](../README.md#install)) | tested | tested | tested |
| OpenAI Codex: CLI, IDE extension, ChatGPT desktop app | documented | documented | no |
| Cursor (now Grok Build): desktop app | documented | documented | no |
| Antigravity CLI (replaced Gemini CLI for individual users) | documented | documented | no |
| Gemini CLI (Code Assist Standard or Enterprise, paid API keys) | documented | documented | no |
| VS Code with GitHub Copilot | documented | documented | no |
| Claude Desktop | documented | not covered | no |

"Documented" means the vendor documents the mechanism (stdio MCP servers, or skill
folders with a `SKILL.md`) and this page follows that documentation. This repository has
not run it.

The skill and the server work alone or together. With only the skill, the agent writes R
code for you to run. With only the server, the agent sees the `did_*` tools but not the
step guides. With both, the skill tells the agent to use the tools when they are present.

## Before you start

1. Install R 4.x and Node.js 22 or newer. Clone the repository and install the R
   packages:

   ```bash
   git clone https://github.com/zhangxiany-tamu/DID.git
   cd DID
   Rscript mcp/r/install_packages.R --required-only
   ```

2. Note the absolute paths that the snippets below need:

   ```bash
   pwd                 # the clone: /absolute/path/to/DID below
   command -v Rscript  # /absolute/path/to/Rscript below
   command -v node     # then node --version: 22 or newer
   ```

   The server is the prebuilt file `mcp/bundle/did-mcp.mjs`, so there is no `npm` step.
   It loads its R code from `mcp/r/`, so point the client at the file inside the clone,
   not at a copy.

3. In every snippet:

   - Replace `/absolute/path/to/DID` and `/absolute/path/to/Rscript` with your paths.
   - Keep `R_PATH` even when `Rscript` is on your `PATH`. An app started from a desktop
     icon may not use your terminal's `PATH`.
   - If the client cannot find `node`, or finds a version older than 22, replace `node`
     with the full path from `command -v node`.
   - If the config file already exists, add the entry to its list of servers instead of
     replacing the file.
   - On Windows, write each backslash in a path twice inside quoted strings. This
     repository has not been tested on Windows.

4. Time limits. did-mcp stops a tool call after 2 minutes, 10 minutes for `did_estimate`
   and 15 minutes for `did_compare_estimators` and `did_honest_sensitivity` (see
   [Configuration](../mcp/README.md#configuration)). Codex, Antigravity CLI and Gemini CLI
   stop tool calls sooner by default, so their snippets allow 15 minutes. The Cursor,
   VS Code and Claude Desktop pages do not document a tool-call limit.

5. Your data. Whatever the tools return is sent to the client's model provider. See
   [What reaches the model provider](../README.md#what-reaches-the-model-provider).

## Link the skill once

Codex, Cursor and Gemini CLI all read skills from `~/.agents/skills/`:

```bash
mkdir -p ~/.agents/skills
ln -s "/absolute/path/to/DID/skill" ~/.agents/skills/did-analysis
```

Name the link `did-analysis`: the Agent Skills specification requires a skill's folder to
carry the skill's name. A link, unlike a copy, stays current after `git pull`. Antigravity
CLI and VS Code with Copilot read other folders; see the
[Antigravity CLI](#antigravity-cli) and [VS Code](#vs-code-with-github-copilot) sections.

Cursor also reads `~/.claude/skills/`. If you ran `./install.sh` for Claude Code, it may
list the skill twice.

## Check the setup

In a new session, ask: "Call did_ping and show me the result." The answer should include
`pong: true` and a `setup` field. If `setup.ready` is false, run the command in
`setup.install_command`. To check the skill, call it by name as each section shows.

## OpenAI Codex

OpenAI's Codex documentation now lives at learn.chatgpt.com; the old
developers.openai.com/codex pages redirect there. The desktop app those pages describe is
the ChatGPT desktop app, in which you choose Codex. The Codex CLI, the Codex IDE extension
and the ChatGPT desktop app share one configuration, so one setup covers all three.

**MCP server.** Add this to `~/.codex/config.toml`, or to `.codex/config.toml` in a
project that Codex trusts:

```toml
[mcp_servers.did-mcp]
command = "node"
args = ["/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"]
tool_timeout_sec = 900

[mcp_servers.did-mcp.env]
R_PATH = "/absolute/path/to/Rscript"
```

Codex stops a tool call after 60 seconds unless `tool_timeout_sec` says otherwise; 900
seconds matches did-mcp's longest limit. Keep `tool_timeout_sec` above the `env` table,
because a TOML key below a table header belongs to that table.

The command below writes the same table without the time limit, so add that line
afterwards:

```bash
codex mcp add did-mcp --env R_PATH="/absolute/path/to/Rscript" -- node "/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"
```

The ChatGPT desktop app (Settings, then MCP servers) and the IDE extension (gear menu,
then MCP servers) also have an Add server form for the same configuration. Restart Codex,
the app or the extension after a change. `codex mcp list` shows the servers Codex reads.

**Skill.** Codex loads Agent Skills. It reads `~/.agents/skills/` for the user, and
`.agents/skills/` in each folder from the working directory up to the repository root. It
follows symlinked skill folders, so the [link](#link-the-skill-once) works. Codex notices
new skills by itself; restart it if the skill does not appear. In the CLI or the IDE
extension, run `/skills` or type `$did-analysis` to call the skill by name. Codex can also
choose it when a request matches its description.

Sources, checked on 2026-12-09:
[Model Context Protocol](https://learn.chatgpt.com/docs/extend/mcp),
[configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference),
[Build skills](https://learn.chatgpt.com/docs/build-skills),
[ChatGPT desktop app](https://learn.chatgpt.com/docs/app).

## Cursor (now Grok Build)

Cursor's website says "Cursor is now Grok Build", and cursor.com/docs redirects to
docs.grok.com/build. This section follows those pages. It covers the desktop app: the
editor and its Agents Window. The older `cursor-agent` CLI reads the same `mcp.json` and
skill folders in your home folder. The `grok` terminal command (the Terminal UI) has its
own configuration and is not covered here.

**MCP server.** Add this to `~/.cursor/mcp.json` for every project, or to
`.cursor/mcp.json` in one project:

```json
{
  "mcpServers": {
    "did-mcp": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"],
      "env": {
        "R_PATH": "/absolute/path/to/Rscript"
      }
    }
  }
}
```

The docs list `type` as required for a stdio server, and say that `command` must be on
your system path or be a full path. Restart the app after editing the file.

**Skill.** Cursor loads Agent Skills from `~/.agents/skills/` and `~/.cursor/skills/` for
the user, and from `.agents/skills/` and `.cursor/skills/` in a project. For
compatibility it also reads `~/.claude/skills/`, `~/.codex/skills/`, `.claude/skills/` and
`.codex/skills/`. Type `/` in Agent chat and search for `did-analysis` to call the skill.
The docs do not say whether Cursor follows symlinked skill folders. If the
[link](#link-the-skill-once) does not show up, replace it with a copy:

```bash
rm ~/.agents/skills/did-analysis   # removes the link only
cp -R "/absolute/path/to/DID/skill" ~/.agents/skills/did-analysis
```

To update the copy after a `git pull`, delete the copied folder and run the `cp` line
again. Copying onto the existing folder would put the new copy inside it.

Sources, checked on 2026-12-09:
[cursor.com](https://cursor.com),
[MCP](https://docs.grok.com/build/agents-window/mcp),
[Agent Skills](https://docs.grok.com/build/agents-window/skills),
[what each surface reads from your home folder](https://docs.grok.com/build/agents-window/customize-cursor#what-each-surface-reads-from-your-home-folder).

## Antigravity CLI

Antigravity CLI (`agy`) is Google's replacement for Gemini CLI. Google moved individual
users to it on 18 June 2026; the [Gemini CLI section](#gemini-cli) says who can still use
Gemini CLI. This section follows Google's Antigravity documentation and covers the CLI.
The docs say the Antigravity App reads the same files in `~/.gemini/config/`.

**MCP server.** Add this to `~/.gemini/config/mcp_config.json` for every project, or to
`.agents/mcp_config.json` in one workspace:

```json
{
  "mcpServers": {
    "did-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"],
      "env": {
        "R_PATH": "/absolute/path/to/Rscript"
      },
      "timeoutSeconds": 900
    }
  }
}
```

By default Antigravity stops a tool call after 3 minutes, so the snippet allows 15 minutes.
The same value also limits how long the server has to connect; 900 seconds leaves plenty.
Run `/mcp` in a session, or `agy mcp list` in a terminal, to see whether the server
connected. If you set up did-mcp for Gemini CLI, check that this file has the entry above:
Gemini CLI kept servers in `~/.gemini/settings.json`, with `timeout` in milliseconds.

**Skill.** The Antigravity CLI reads skills from `~/.gemini/config/skills/` (shared with
the Antigravity App), `~/.gemini/antigravity-cli/skills/` and `~/.gemini/skills/`, and
from `.agents/skills/` in the workspace folder and each parent folder up to the repository
root. The docs do not list `~/.agents/skills/`, so do not rely on the
[link](#link-the-skill-once) here. For skills kept in a checkout, the docs describe a
discovery manifest. Create `~/.gemini/config/skills.json`, or add the entry to its
`entries` list if the file exists:

```json
{
  "entries": [
    { "path": "/absolute/path/to/DID/skill" }
  ]
}
```

Write the full path: Antigravity does not expand `~` in this file. The skill then stays
current after `git pull`. Run `/skills` to list the skills with their paths, and type
`/did-analysis` to call the skill. After a change, run `/skills reload` or start a new
conversation. A skill named `did-analysis` in `~/.gemini/antigravity-cli/skills/` or
`~/.gemini/skills/` takes priority, so remove any older copy there. If the skill does not
appear in `/skills`, copy the folder instead, and update the copy as the
[Cursor section](#cursor-now-grok-build) describes:

```bash
mkdir -p ~/.gemini/config/skills
cp -R "/absolute/path/to/DID/skill" ~/.gemini/config/skills/did-analysis
```

Sources, checked on 2026-12-09:
[MCP](https://antigravity.google/docs/mcp/),
[Agent skills](https://antigravity.google/docs/skills/),
[customization discovery](https://antigravity.google/docs/customization-discovery/),
[migrating from Gemini CLI](https://antigravity.google/docs/cli/gcli-migration/),
[CLI reference](https://antigravity.google/docs/cli/reference/).

## Gemini CLI

On 18 June 2026 Gemini CLI stopped serving Google AI Pro and Ultra subscribers and free
use through Gemini Code Assist for individuals; Google moved them to
[Antigravity CLI](#antigravity-cli). Google's announcement says Gemini CLI still works for
organizations with a Gemini Code Assist Standard or Enterprise license, and with paid
Gemini API or Gemini Enterprise Agent Platform API keys. It does not mention free API
keys. This section is for those users. The Gemini CLI home page, checked on 2026-12-09,
says Gemini CLI is being replaced by Antigravity and mentions a transition window for
these users without an end date.

**MCP server.** Add this to `~/.gemini/settings.json` for every project, or to
`.gemini/settings.json` in one project:

```json
{
  "mcpServers": {
    "did-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"],
      "env": {
        "R_PATH": "/absolute/path/to/Rscript"
      },
      "timeout": 900000
    }
  }
}
```

`timeout` is in milliseconds. The default, 600000 (10 minutes), is shorter than did-mcp's
longest limit, so the snippet allows 15 minutes. Check the server with `gemini mcp list`,
or `/mcp list` in a session. Gemini CLI's trusted-folders feature is off by default; if
you turned it on, MCP servers do not connect in a folder you have not trusted.

**Skill.** Gemini CLI loads Agent Skills from `~/.gemini/skills/` or `~/.agents/skills/`
for the user, and from `.gemini/skills/` or `.agents/skills/` in a workspace. The
[link](#link-the-skill-once) should work: the CLI's own `gemini skills link` command also
installs skills as symlinks. Run `/skills list` to see the skill. Gemini CLI asks for your
approval before it activates a skill.

Sources, checked on 2026-12-09:
[Google's announcement](https://developers.googleblog.com/an-important-update-transitioning-gemini-cli-to-antigravity-cli/)
(Google Developers Blog, 19 May 2026),
[Gemini CLI home page](https://geminicli.com/),
[MCP servers](https://geminicli.com/docs/tools/mcp-server/),
[configuration](https://geminicli.com/docs/reference/configuration/),
[trusted folders](https://geminicli.com/docs/cli/trusted-folders/),
[Agent Skills](https://geminicli.com/docs/cli/skills/),
[CLI reference](https://geminicli.com/docs/cli/cli-reference/).

## VS Code with GitHub Copilot

VS Code's documentation now calls Copilot's agent the Copilot harness: in a chat session,
choose Copilot in the Session Target dropdown. The Copilot harness shares its runtime and
its personal MCP file with GitHub Copilot CLI. The older Local harness read
`.vscode/mcp.json`. It is deprecated and will be removed in February 2027, so do not use
`.vscode/mcp.json` for a new setup. VS Code can also run Claude and Codex harnesses; this
section covers only Copilot.

**MCP server.** Add this to `~/.copilot/mcp-config.json` for every workspace (or to
`$COPILOT_HOME/mcp-config.json` when `COPILOT_HOME` is set), or to `.mcp.json` at the root
of one workspace:

```json
{
  "mcpServers": {
    "didMcp": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"],
      "env": {
        "R_PATH": "/absolute/path/to/Rscript"
      },
      "tools": ["*"]
    }
  }
}
```

VS Code's docs ask for camelCase server names, hence `didMcp`. `"tools": ["*"]` makes all
of the server's tools available; it does not bypass tool approvals. Instead of editing the
file, you can run `Chat: Open Customizations`, select MCP Servers, add a server with
Command (stdio), and pick Global, then Copilot Global. The same MCP Servers page lists the
server. The docs say that adding a configuration does not show that a session can use it,
so finish with the [did_ping check](#check-the-setup).

**Skill.** For the Copilot harness, VS Code documents `~/.copilot/skills/` for personal
skills and `.github/skills/` for a project:

```bash
mkdir -p ~/.copilot/skills
ln -s "/absolute/path/to/DID/skill" ~/.copilot/skills/did-analysis
```

Start a new chat and type `/`: the skill should be in the menu. The docs do not say
whether VS Code follows symlinked skill folders. If the skill does not appear, copy the
folder instead, as in the [Cursor section](#cursor-now-grok-build), with
`~/.copilot/skills` in place of `~/.agents/skills`.

Sources, checked on 2026-12-09:
[Add MCP servers](https://code.visualstudio.com/docs/agent-customization/mcp-servers),
[MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration),
[agent harnesses](https://code.visualstudio.com/docs/agents/concepts/agent-harnesses),
[Agent Skills](https://code.visualstudio.com/docs/agent-customization/agent-skills),
[Agent Skills reference](https://code.visualstudio.com/docs/agents/reference/agent-skills-reference).

## Claude Desktop

This section covers the MCP server only.

**MCP server.** Add this to `claude_desktop_config.json`:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`
- Linux: `~/.config/Claude/claude_desktop_config.json`

The MCP documentation opens the file from Settings, Developer, Edit Config.

```json
{
  "mcpServers": {
    "did-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"],
      "env": {
        "R_PATH": "/absolute/path/to/Rscript"
      }
    }
  }
}
```

Paths must be absolute. Quit Claude Desktop completely and start it again after saving.
To see the server and its tools, click "+" in the chat box, then Connectors. On macOS the
logs are in `~/Library/Logs/Claude`; `mcp-server-did-mcp.log` holds the server's error
output. Anthropic's help article also describes desktop extensions (`.mcpb` files); this
repository does not ship one.

**Skill.** Not covered. Without it, Claude sees the tool descriptions but not the step
guides. Paste `skill/SKILL.md`, or the step guide you need from `skill/references/`, into
the conversation if you want them. Anthropic's help center describes uploading a skill as
a ZIP file to a Claude account; this repository has not tried that with `did-analysis`.

Sources, checked on 2026-12-09:
[Connect to local MCP servers](https://modelcontextprotocol.io/docs/develop/connect-local-servers)
(MCP documentation),
[Getting started with local MCP servers on Claude Desktop](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop),
[Use skills in Claude](https://support.claude.com/en/articles/12512180-use-skills-in-claude).

## The did-pipeline workflow

`did-pipeline` is a Claude Code dynamic workflow ([`workflow/README.md`](../workflow/README.md)).
Only Claude Code runs it; none of the clients above can. In another client, ask for the
five steps in one conversation, as in the README's [quick start](../README.md#quick-start),
with the skill and the `did_*` tools. That run has no independent reviewers.

## If it does not work

- **The client cannot start the server.** Run it by hand in a terminal:

  ```bash
  R_PATH="/absolute/path/to/Rscript" node "/absolute/path/to/DID/mcp/bundle/did-mcp.mjs"
  ```

  It prints nothing and waits for a client; stop it with Ctrl-C. If it prints an error
  instead, for example about the Node.js version, fix that first.
- **`did_ping` lists R packages as missing that you have installed.** The server runs
  `Rscript --vanilla`, which skips `~/.Renviron` and `.Rprofile`. A client may also not
  pass on your terminal's environment: Codex passes only some variables, and `env_vars`
  in its table adds more. Compare the library paths in `did_ping`'s
  `bridge.package_provenance` with `.libPaths()` in your own R session. Then add
  `R_LIBS_USER`, set to your library path, to the server's `env`.
- **Long tool calls stop early.** Raise the client's limit: `tool_timeout_sec` in Codex,
  `timeoutSeconds` in Antigravity CLI, `timeout` in Gemini CLI.
- **Anything else.** See [Troubleshooting](../mcp/README.md#troubleshooting) in the server
  README, then open a [GitHub issue](https://github.com/zhangxiany-tamu/DID/issues).
