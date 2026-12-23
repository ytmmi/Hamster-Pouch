fn main() {
    // unrar_sys on Windows MSVC references Registry/Token/Crypto APIs from advapi32.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rustc-link-lib=advapi32");
    }
}
