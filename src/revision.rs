//! Versions identify original file bytes, including any BOM and line terminators.
use crate::file_snapshot::SealedSnapshot;
use sha2::{Digest, Sha256};
use std::io::{self, Read};

pub(crate) fn revision(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(crate) fn snapshot_revision(snapshot: &SealedSnapshot) -> io::Result<String> {
    if let Some(bytes) = snapshot.memory_bytes() {
        return Ok(revision(bytes));
    }
    let mut reader = snapshot.open_reader(0)?;
    let mut digest = Sha256::new();
    let mut buf = [0; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            return Ok(hex::encode(digest.finalize()));
        }
        digest.update(&buf[..n]);
    }
}
