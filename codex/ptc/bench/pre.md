## FastCtx
In Code Mode, use these async globals directly. Paths are relative to the project or absolute. Print only what's useful.
- await glob(pattern, path=".") → paths. Glob string or array.
- await grep(regexString, path=".", options={}) → paths. Use {output_mode:"content"} for {path,line,text} rows. Rust regex.
- await read(path, offset=1, limit?) → text. Pass paths instead for [{path,text,nextOffset,error}]. Lines start at 1.
- await replace(pathOrPaths, regexString, replacement, options={}) → {count,failed,failures}. Options include dry_run, literal, glob (array), max_replacements. Use apply_patch for focused edits.
Use the built-in shell for commands.
