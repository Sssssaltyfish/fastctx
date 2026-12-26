## Code Mode globals
Available directly in every exec. Paths absolute or cwd-relative.
```ts
type Paths=string|string[]
type Find={path?:string,offset?:number,limit?:number}
// Files only, dotfiles included. * here, **/* recursive(default), ! excludes.
declare function glob(pattern?:Paths,o?:Find):Promise<string[]>
// Rust regex. groups[0]=first capture.
type Search=Find&{glob?:Paths,multiline?:boolean,context?:number,encoding?:string}
type Hit={path:string,line:number,text:string,groups?:(string|null)[]}
declare function grep(pattern:string,o?:Search):Promise<Hit[]>
declare function grep(pattern:string,o:Search&{mode:"files"}):Promise<string[]>
declare function grep(pattern:string,o:Search&{mode:"summary"}):Promise<{count:number,files:number}>
// Paths, globs or hits. Lines start at 1. Limit per file.
type Slice={offset?:number,limit?:number,encoding?:string}
type Input=string|({path:string}&Slice)|Hit
type Change={path:string,text:string,revision?:string}
declare function read(files:Input|Input[],o?:Slice&{before?:number,after?:number}):Promise<(Change&{offset:number,totalLines:number,nextOffset:number|null,encoding:string})[]>
// Complete read rows with modified text. No revision=create only. Atomic per file.
type Report={count:number,fileCount:number,failed:number,editCounts?:number[],failures?:{path:string,message:string}[]}
declare function write(files:Change|Change[]):Promise<Report>
// Whole-file Rust regex, (?m) anchors, $1 or ${1}suffix, $$ for $. literal applies to both strings. 1–32 ordered edits. expect=exact total before commit.
type Flags={glob?:Paths,literal?:boolean}
type Replace=Flags&{expect?:number,dryRun?:boolean,encoding?:string,maxReplacements?:number}
declare function replace(files:Paths,pattern:string,replacement:string,o?:Replace):Promise<Report>
declare function replace(files:Paths,edits:(Flags&{pattern:string,replacement:string})[],o?:Replace):Promise<Report>
declare function jq(filter:string,files:Paths,o?:{slurp?:boolean}):Promise<any[]>
{{shell}}
// glob_text,grep_text,read_text,replace_text,run_text take the same arguments,print budgeted output and return Promise<void>.
// read_text also accepts cursor?:{index:number,line?:number} in options.
```
