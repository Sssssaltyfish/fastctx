## Code Mode globals

These async functions are available at top level in every Code Mode exec. Call them directly, without a namespace or tool lookup. Prefer them for local file operations. Paths are project-relative or absolute. Use the built-in shell for commands and apply_patch for focused edits.

### `glob`
Find files. Exclusions start with !. Returns absolute paths.
```ts
declare function glob(pattern: string | string[], path?: string): Promise<string[]>
```

### `grep`
Search with a Rust regex. Returns matching paths by default.
```ts
type Filter = { glob?: string[], literal?: boolean, case_insensitive?: boolean }
declare function grep(pattern: string, path?: string, options?: Filter): Promise<string[]>
declare function grep(pattern: string, path: string, options: Filter & {output_mode: "content"}): Promise<{path: string, line: number, text: string}[]>
```

### `read`
Read text, starting at line 1 by default. Array results preserve input order. Check per-file errors and continuation lines.
```ts
type RangeSpec = {path: string, offset?: number, limit?: number}
type FileText = {path: string, text: string, nextOffset?: number | null} | {path: string, error: string}
declare function read(path: string, offset?: number, limit?: number): Promise<string>
declare function read(files: (string | RangeSpec)[], offset?: number, limit?: number): Promise<FileText[]>
```

### `replace`
Replace a Rust regex across a file, directory or list of files. Use $1 for captures. Check failures before retrying.
```ts
declare function replace(path: string | string[], pattern: string, replacement: string, options?: Filter & {dry_run?: boolean, max_replacements?: number, dot_all?: boolean}): Promise<{count: number, failed: number, failures: unknown[]}>
```
