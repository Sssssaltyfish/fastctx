## Code Mode globals
Try using `read`, `write`, and `run` for routine workspace operations. Compose them directly in Code Mode, or use `read_text` and `run_text` for direct inspection.
Async in exec. Paths relative to cwd or absolute.
```ts
// Git Bash. timeout_ms kills the process (1..240000, default 120000). No session.
declare function run(cmd:string,options?:{workdir?:string,timeout_ms?:number}):Promise<{stdout:string,stderr:string,exit_code:number,timed_out:boolean,truncated:boolean}>
// Paths or globs. 1-based lines, limit per file.
type FileRow={path:string,text:string,revision?:string}
declare function read(files:string|string[],options?:{offset?:number,limit?:number}):Promise<(FileRow&{offset:number,total_lines:number,next_offset:number|null})[]>
// Modify complete read rows. Omit revision only to create.
declare function write(files:FileRow|FileRow[]):Promise<{count:number,file_count:number,failed:number}>
// run_text,read_text print instead (Promise<void>). Same options plus max_output_tokens?:number (>=16).
// read_text also accepts cursor?:{index:number,line?:number,round?:number}.
```
