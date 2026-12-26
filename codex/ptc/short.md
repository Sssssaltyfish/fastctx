## Code Mode globals
```ts
// Paths: absolute or cwd-relative. *_text prints budgeted output.
type Paths=string|string[]
type Find={path?:string,offset?:number,limit?:number}
// Files only. * here, **/* recursive(default), ! excludes.
declare function glob(pattern?:Paths,o?:Find):Promise<string[]>
declare function glob_text(pattern?:Paths,o?:Find):Promise<void>
// Rust regex, no lookaround/backrefs. groups[0]=first capture.
type Search=Find&{glob?:Paths,multiline?:boolean,context?:number,encoding?:string}
type Hit={path:string,line:number,text:string,groups?:(string|null)[]}
declare function grep(pattern:string,o?:Search):Promise<Hit[]>
declare function grep(pattern:string,o:Search&{mode:"files"}):Promise<string[]>
declare function grep(pattern:string,o:Search&{mode:"summary"}):Promise<{count:number,files:number}>
declare function grep_text(pattern:string,o?:Search&{mode?:"files"|"summary"}):Promise<void>
// Paths, globs or hits. Lines start at 1. Limit per file.
type Slice={offset?:number,limit?:number,encoding?:string}
type Input=string|({path:string}&Slice)|Hit
type Read=Slice&{before?:number,after?:number}
type Change={path:string,text:string,revision?:string}
declare function read(files:Input|Input[],o?:Read):Promise<(Change&{offset:number,totalLines:number,nextOffset:number|null,encoding:string})[]>
declare function read_text(files:Input|Input[],o?:Read&{cursor?:{index:number,line?:number}}):Promise<void>
// Complete read rows with modified text. No revision=create only. Atomic per file.
type Report={count:number,fileCount:number,failed:number,editCounts?:number[],failures?:{path:string,message:string}[]}
declare function write(files:Change|Change[]):Promise<Report>
// Whole-file Rust regex, (?m) anchors, $1 or ${1}suffix, $$ for $. literal applies to both strings. 1–32 ordered edits. expect=exact total before commit.
type Flags={glob?:Paths,literal?:boolean}
type Edit=Flags&{pattern:string,replacement:string}
type Replace=Flags&{expect?:number,dryRun?:boolean,encoding?:string,maxReplacements?:number}
declare function replace(files:Paths,pattern:string,replacement:string,o?:Replace):Promise<Report>
declare function replace(files:Paths,edits:Edit[],o?:Replace):Promise<Report>
declare function replace_text(files:Paths,pattern:string,replacement:string,o?:Replace):Promise<void>
declare function replace_text(files:Paths,edits:Edit[],o?:Replace):Promise<void>
// JSON files or globs. One entry per output value.
declare function jq(filter:string,files:Paths,o?:{slurp?:boolean}):Promise<any[]>
// PowerShell. Live sessionId for tools.write_stdin.
type Run={cwd?:string,maxTokens?:number,yieldMs?:number}
declare function run(command:string,o?:Run):Promise<{output:string,exitCode:number|null,sessionId?:number}>
declare function run_text(command:string,o?:Run):Promise<void>
```
