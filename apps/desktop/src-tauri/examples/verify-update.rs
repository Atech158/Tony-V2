//! Verify the staged release with the same verifier used by Tauri's updater.
use base64::{engine::general_purpose::STANDARD,Engine};
use minisign_verify::{PublicKey,Signature};
fn main() -> Result<(),Box<dyn std::error::Error>> {
    let artifact=std::env::args().nth(1).ok_or("Pass the signed .app.tar.gz path")?;
    let data=std::fs::read(&artifact)?;
    let public_text=String::from_utf8(STANDARD.decode(include_str!("../updater-public-key.txt").trim())?)?;
    let signature_text=String::from_utf8(STANDARD.decode(std::fs::read_to_string(format!("{artifact}.sig"))?.trim())?)?;
    let public=PublicKey::decode(&public_text)?;let signature=Signature::decode(&signature_text)?;
    public.verify(&data,&signature,true)?;
    let version=env!("CARGO_PKG_VERSION");
    assert_eq!(signature.trusted_comment().split('\t').find_map(|s|s.strip_prefix("version:")),Some(version));
    let mut tampered=data.clone();tampered[0]^=1;
    assert!(public.verify(&tampered,&signature,true).is_err());
    let forged=Signature::decode(&signature_text.replace(&format!("version:{version}"),"version:999.0.0"))?;
    assert!(public.verify(&data,&forged,true).is_err());
    println!("Updater signature and signed version verified; changed bytes and forged version rejected: PASS");
    Ok(())
}
