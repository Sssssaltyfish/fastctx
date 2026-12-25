//! Captures belong to the same row, page and occurrence as their text.
use fastctx::grep_tool::grep_files;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

fn search(text: &str, mut args: Value) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("input.txt");
    std::fs::write(&path, text).unwrap();
    args["path"] = json!(path);
    args["data"] = json!(true);
    args["output_mode"] = json!("content");
    let result = grep_files(
        serde_json::from_value(args).unwrap(),
        CancellationToken::new(),
    );
    assert!(!result.is_error, "{result:?}");
    result.data.unwrap()
}

#[test]
fn line_and_occurrence_captures_follow_their_own_paging() {
    let input = "header\n界 foo=12 bar=\nfoo=34\n";
    let mut args =
        json!({"pattern":r"(?P<key>foo|bar)=(\d+)?()", "before_context":1, "head_limit":1});
    let first = search(input, args.clone());
    assert_eq!(first["matches"][0]["text"], "界 foo=12 bar=");
    assert_eq!(first["matches"][0]["groups"], json!(["foo", "12", ""]));
    assert_eq!(first["matches"][0]["before"], "header");
    assert_eq!(first["nextOffset"], 1);
    args["offset"] = first["nextOffset"].clone();
    assert_eq!(
        search(input, args.clone())["matches"][0]["groups"],
        json!(["foo", "34", ""])
    );
    args["only_matching"] = json!(true);
    let second = search(input, args);
    assert_eq!(second["matches"][0]["text"], "bar=");
    assert_eq!(second["matches"][0]["groups"], json!(["bar", null, ""]));
    assert_eq!(second["nextOffset"], 2);
}

#[test]
fn multiline_captures_retain_the_original_match_and_case() {
    let data = search(
        "α:foo\r\nβ:BAR\r\n",
        json!({
            "pattern": r"(α:(foo)\nβ:(bar))", "case_insensitive":true, "multiline":true
        }),
    );
    let row = &data["matches"][0];
    assert_eq!(row["line"], 1);
    assert_eq!(row["endLine"], 2);
    assert_eq!(row["groups"], json!(["α:foo\r\nβ:BAR", "foo", "BAR"]));
    let plain = search("foo\n", json!({"pattern":"(?:foo)"}));
    assert!(plain["matches"][0].get("groups").is_none());
}
