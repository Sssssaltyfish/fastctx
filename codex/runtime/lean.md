## Code Mode globals
Try using `read`, `write`, and `run` for routine workspace operations. Compose them directly in Code Mode, or use `read_text` and `run_text` for direct inspection.
Async in exec. Paths relative to cwd or absolute.
```ts
// Git Bash. timeoutMs 1..240000, default 120000.
declare function run(cmd:string,o?:{cwd?:string,timeoutMs?:number}):Promise<{stdout:string,stderr:string,exitCode:number,timedOut:boolean,truncated:boolean}>
// Paths or globs. 1-based lines, limit per file.
type FileRow={path:string,text:string,revision?:string}
declare function read(files:string|string[],o?:{offset?:number,limit?:number}):Promise<(FileRow&{offset:number,totalLines:number,nextOffset:number|null})[]>
// Modify complete read rows. Omit revision only to create.
declare function write(files:FileRow|FileRow[]):Promise<{count:number,fileCount:number,failed:number}>
// run_text,read_text print instead (Promise<void>). Same options plus maxTokens?:number (>=16).
// read_text also accepts cursor?:{index:number,line?:number,round?:number}.
```
