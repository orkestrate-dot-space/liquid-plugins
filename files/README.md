# files: how the app reaches files and programs

A plugin can always use its own language's functions for files and programs, and usually should. Use this plugin when
your app may one day need to work somewhere else, such as on another computer, in a container, or on files that exist
only in memory. The other plugins then go through it:

```ts
import { call } from 'liquid'

const text = await call('files.read', { path: 'notes.md' })
const { out, code } = await call('files.run', { command: ['git', 'status'] })
```

Its tools are `read`, `write`, `list`, `about`, `remove` and `run`. `run` can stream its output, and stops the program
when the call is cancelled. To reach files another way, change `plugins/files` or replace it with another plugin that
has the same tools. That changes it for every plugin at once, while the app runs.

It has no restrictions: it can do anything your user account can. Agents see its tools too, unless `mcp` in
`liquid.json` lists others. To allow only some things, write a plugin that joins in before `files.write` and
`files.run` and throws for anything not allowed.
