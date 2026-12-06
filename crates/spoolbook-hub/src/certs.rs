//! The Hub's own certificate authority. A phone trusts it once (an iPhone
//! installs a profile; Android adds a CA certificate), and then every
//! certificate the Hub makes for its current names and addresses is trusted.

use std::net::IpAddr;

use base64::Engine;
use rcgen::{BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose};
use time::{Duration, OffsetDateTime};

/// The CA's certificate and private key, as PEM. The app keeps the key in the
/// OS keychain.
#[derive(Clone)]
pub struct Ca {
    pub cert_pem: String,
    pub key_pem: String,
}

fn e<E: std::fmt::Display>(x: E) -> String {
    format!("Certificate error: {x}")
}

impl Ca {
    pub fn generate(library_name: &str) -> Result<Ca, String> {
        let mut params = CertificateParams::new(Vec::<String>::new()).map_err(e)?;
        params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
        params.distinguished_name.push(DnType::CommonName, format!("SpoolBook Hub ({library_name})"));
        params.distinguished_name.push(DnType::OrganizationName, "SpoolBook");
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign, KeyUsagePurpose::DigitalSignature];
        let now = OffsetDateTime::now_utc();
        params.not_before = now - Duration::days(1);
        params.not_after = now + Duration::days(3650);
        let key = KeyPair::generate().map_err(e)?;
        let cert = params.self_signed(&key).map_err(e)?;
        Ok(Ca { cert_pem: cert.pem(), key_pem: key.serialize_pem() })
    }

    /// A server certificate for these names and addresses, signed by the CA.
    pub fn leaf(&self, names: &[String], ips: &[IpAddr]) -> Result<(String, String), String> {
        let ca_key = KeyPair::from_pem(&self.key_pem).map_err(e)?;
        let ca_cert = CertificateParams::from_ca_cert_pem(&self.cert_pem).map_err(e)?.self_signed(&ca_key).map_err(e)?;
        let mut sans: Vec<String> = names.to_vec();
        sans.extend(ips.iter().map(|ip| ip.to_string()));
        let mut params = CertificateParams::new(sans).map_err(e)?;
        params.distinguished_name.push(DnType::CommonName, names.first().cloned().unwrap_or_else(|| "spoolbook.local".into()));
        params.key_usages = vec![KeyUsagePurpose::DigitalSignature, KeyUsagePurpose::KeyEncipherment];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        let now = OffsetDateTime::now_utc();
        params.not_before = now - Duration::days(1);
        // Apple devices refuse server certificates valid for more than 825 days.
        params.not_after = now + Duration::days(397);
        let key = KeyPair::generate().map_err(e)?;
        let cert = params.signed_by(&key, &ca_cert, &ca_key).map_err(e)?;
        // Send the chain so devices can link the leaf to the trusted CA.
        Ok((format!("{}{}", cert.pem(), self.cert_pem), key.serialize_pem()))
    }
}

/// The first 16 bytes of the SHA-256 of the CA certificate, as hex. Pairing
/// links carry it, so a Familiar can check the certificate it downloads.
pub fn fingerprint(pem: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    Ok(hex::encode(&Sha256::digest(der_of(pem)?)[..16]))
}

fn der_of(pem: &str) -> Result<Vec<u8>, String> {
    let b64: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
    base64::engine::general_purpose::STANDARD.decode(b64).map_err(e)
}

/// An iPhone and iPad profile that installs the CA. After installing it, the
/// person turns on full trust in Settings, General, About, Certificate Trust
/// Settings.
pub fn mobileconfig(ca_pem: &str, library_name: &str) -> Result<String, String> {
    let der = base64::engine::general_purpose::STANDARD.encode(der_of(ca_pem)?);
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let name = esc(library_name);
    let uuid = |seed: &str| {
        use sha2::Digest;
        let h = hex::encode(sha2::Sha256::digest(format!("{seed}{ca_pem}").as_bytes()));
        format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]).to_uppercase()
    };
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>PayloadCertificateFileName</key><string>spoolbook-ca.crt</string>
      <key>PayloadContent</key><data>{der}</data>
      <key>PayloadDisplayName</key><string>SpoolBook Hub ({name})</string>
      <key>PayloadIdentifier</key><string>app.spoolbook.hub.ca.cert</string>
      <key>PayloadType</key><string>com.apple.security.root</string>
      <key>PayloadUUID</key><string>{u1}</string>
      <key>PayloadVersion</key><integer>1</integer>
    </dict>
  </array>
  <key>PayloadDescription</key><string>Lets this device open the SpoolBook Hub on your network securely, so the camera can scan labels.</string>
  <key>PayloadDisplayName</key><string>SpoolBook Hub: {name}</string>
  <key>PayloadIdentifier</key><string>app.spoolbook.hub.ca</string>
  <key>PayloadRemovalDisallowed</key><false/>
  <key>PayloadType</key><string>Configuration</string>
  <key>PayloadUUID</key><string>{u2}</string>
  <key>PayloadVersion</key><integer>1</integer>
</dict>
</plist>
"#,
        u1 = uuid("cert"),
        u2 = uuid("profile"),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaf_chains_to_the_ca() {
        let ca = Ca::generate("Test").unwrap();
        let (chain, key) = ca.leaf(&["test-shop.local".into()], &["192.168.1.20".parse().unwrap()]).unwrap();
        assert_eq!(chain.matches("BEGIN CERTIFICATE").count(), 2);
        assert!(key.contains("PRIVATE KEY"));
        let profile = mobileconfig(&ca.cert_pem, "Lundo's <Shop>").unwrap();
        assert!(profile.contains("com.apple.security.root"));
        assert!(profile.contains("Lundo's &lt;Shop&gt;"));
    }
}
