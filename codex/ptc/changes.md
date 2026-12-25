type Replace = Flags & {expect?:number, dryRun?:boolean, maxReplacements?:number, encoding?:string, fallbackEncoding?:string}
type Report = {count:number, fileCount:number, editCounts?:number[], failed:number, failures?:{path:string,message:string}[], skipped?:number, unreachable?:number, truncated?:boolean}
// File, directory with glob, or exact file list. 1–32 ordered rules. expect requires this exact total before writing.
// Whole-file Rust regex, (?m) line anchors. $1, ${1}suffix, $name, $$ for $. literal treats both strings literally. Empty matches require maxReplacements.
<!-- write -->
// Batch update complete read rows by changing .text and keeping revision. Without revision, create only. Unchanged files skipped. Atomic per file.
type Change = {path:string,text:string,revision?:string}
declare function write(files:Change|Change[]):Promise<Report>
<!-- edit -->
// Batch update complete rows from read. Return new text or undefined to skip. Checks original revisions. Atomic per file.
declare function edit(files:{path:string,text:string,revision?:string}[], transform:(text:string,path:string)=>string|void):Promise<Report>
<!-- jq -->
// Run jq on JSON files or globs. Returns an array of output values. slurp feeds all inputs to the filter as one array.
declare function jq(filter:string, files:Paths, options?:{slurp?:boolean}):Promise<any[]>
