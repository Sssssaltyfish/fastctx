## Code Mode globals

Call these async functions directly in every exec. Paths may be absolute or relative to the session cwd. Use structured results in JS and text() for your own summaries.

```ts
type Paths = string | string[]
type Find = {path?:string, offset?:number, limit?:number}
type Glob = Find & {sort?:"path"|"modified", ignore?:boolean}
// Default **/*, ! excludes. Search offset skips entries. limit caps total results.
declare function glob(pattern?:Paths, options?:Glob):Promise<string[]>

type Search = Find & {glob?:Paths, type?:string, caseInsensitive?:boolean, multiline?:boolean, onlyMatching?:boolean, context?:number, before?:number, after?:number, encoding?:string, fallbackEncoding?:string}
type Hit = {path:string, line:number, text:string, endLine?:number, column?:number, before?:string, after?:string, groups?:(string|null)[]}
// Rust regex. groups[0] is the first capture. onlyMatching returns each occurrence.
declare function grep(pattern:string, options?:Search & {mode?:"content"}):Promise<Hit[]>
declare function grep(pattern:string, options:Search & {mode:"files"}):Promise<string[]>
declare function grep(pattern:string, options:Search & {mode:"count"}):Promise<{path:string,count:number}[]>
declare function grep(pattern:string, options:Search & {mode:"summary"}):Promise<{count:number,files:number}>

type Slice = {offset?:number, limit?:number, encoding?:string}
type Input = string | ({path:string} & Slice) | Hit
type Read = Slice & {before?:number, after?:number}
// Batch paths and globs together. {path} is exact. offset starts at line 1, limit is per file. For hits use before/after to merge overlapping excerpts.
declare function read(files:Input|Input[], options?:Read):Promise<{path:string,text:string,offset:number,totalLines:number,nextOffset:number|null,encoding:string}[]>

type Flags = {glob?:Paths, literal?:boolean, caseInsensitive?:boolean, dotAll?:boolean}
type Edit = Flags & {pattern:string, replacement:string}
type Replace = Flags & {dryRun?:boolean, maxReplacements?:number, encoding?:string, fallbackEncoding?:string}
type Report = {count:number, fileCount:number, files:{path:string,count:number}[], editCounts?:number[], failed:number, failures:{path:string,message:string}[], skipped:number, unreachable:number, truncated:boolean}
// File, directory with optional glob filter, or exact cwd file list. Rust regex, $1 captures. Rules run in order.
declare function replace(files:Paths, pattern:string, replacement:string, options?:Replace):Promise<Report>
declare function replace(files:Paths, edits:Edit[], options?:Replace):Promise<Report>
```
<!-- text -->
For inspection, *_text prints compact, token-budgeted results. Resume a partial read with the same selection and the supplied cursor.

```ts
declare function glob_text(pattern?:Paths, options?:Glob):Promise<void>
declare function grep_text(pattern:string, options?:Search & {mode?:"content"|"files"|"count"|"summary"}):Promise<void>
declare function read_text(files:Input|Input[], options?:Read & {cursor?:{index:number,line?:number}}):Promise<void>
declare function replace_text(files:Paths, pattern:string, replacement:string, options?:Replace):Promise<void>
declare function replace_text(files:Paths, edits:Edit[], options?:Replace):Promise<void>
```
<!-- full -->
Run shell commands with exec_command semantics. run_text prints output and any failure or live session ID. Use tools.write_stdin to continue.

```ts
type Run = {cwd?:string,maxTokens?:number,yieldMs?:number}
declare function run(command:string, options?:Run):Promise<{output:string,exitCode:number|null,sessionId?:number}>
declare function run_text(command:string, options?:Run):Promise<void>
```
