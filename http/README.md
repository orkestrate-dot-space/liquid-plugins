# http: connect agents over HTTP

An app's `mcp` command works for agents that can start a program on this computer. This plugin adds a second way in:
MCP over HTTP. Agents connected the first way stay connected, and both see the same tools.

After you load it, the tool `address` gives the address and the key to send with it:

    claude mcp add --transport http --header "Authorization: Bearer KEY" memory http://127.0.0.1:7337/mcp

It listens only on this computer. The key keeps out web pages and other users. Anyone who has it can do whatever the
app can, so don't expose the port to a network without a server in front of it that adds proper protection. To use a
port other than 7337, set `LIQUID_HTTP_PORT` in the app's `.env`.

It also shows how to build other ways in, such as a chat bot, a web page or a timer. `call('liquid.tools')` lists the
tools as agents see them, `call(tool, input, { from: 'agent-1' })` calls one on behalf of an agent, and joining in on
`liquid.changed` and `liquid.told` tells the plugin about new versions and about messages from other plugins.
