//! Count NUL-separated UTF-8 tool sources independently, with no framing tokens.
use std::io::{self, Read};

fn main() -> io::Result<()> {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input)?;
    let encoder = bpe_openai::o200k_base();
    let reference = tiktoken_rs::o200k_base_singleton();
    for source in input.split('\0') {
        let count = encoder.count(source);
        assert_eq!(count, reference.encode_ordinary(source).len());
        println!("{count}");
    }
    Ok(())
}
