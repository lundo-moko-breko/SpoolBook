//! Passwords and keys, kept outside the library folder.
//!
//! Mac and Windows: the system's keychain. Linux: the desktop keyring, or, on a
//! computer that has none (a server, a Raspberry Pi without a desktop), files only
//! this user can read. A locked keyring is an error, never a reason to use a file.

use std::fmt;

#[cfg(any(target_os = "linux", test))]
mod linux;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// Nothing is saved under this name.
    NoEntry,
    /// There is a keychain, but it is locked or it said no.
    Denied(String),
    /// The keychain holds it, or should, but can't be reached at all right now.
    Unavailable(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::NoEntry => f.write_str("nothing saved"),
            Error::Denied(e) | Error::Unavailable(e) => f.write_str(e),
        }
    }
}

impl std::error::Error for Error {}

impl From<keyring::Error> for Error {
    fn from(e: keyring::Error) -> Self {
        match e {
            keyring::Error::NoEntry => Error::NoEntry,
            keyring::Error::PlatformFailure(e) => Error::Unavailable(e.to_string()),
            e => Error::Denied(e.to_string()),
        }
    }
}

/// One saved secret, by service and name.
pub struct Secret {
    service: String,
    name: String,
}

impl Secret {
    pub fn new(service: &str, name: &str) -> Secret {
        Secret { service: service.into(), name: name.into() }
    }

    #[cfg(not(target_os = "linux"))]
    fn entry(&self) -> Result<keyring::Entry, Error> {
        Ok(keyring::Entry::new(&self.service, &self.name)?)
    }

    pub fn get(&self) -> Result<String, Error> {
        #[cfg(not(target_os = "linux"))]
        return Ok(self.entry()?.get_password()?);
        #[cfg(target_os = "linux")]
        linux::shared().get(&self.service, &self.name)
    }

    pub fn set(&self, value: &str) -> Result<(), Error> {
        #[cfg(not(target_os = "linux"))]
        return Ok(self.entry()?.set_password(value)?);
        #[cfg(target_os = "linux")]
        linux::shared().set(&self.service, &self.name, value)
    }

    /// Removes it. Fine when nothing was saved.
    pub fn delete(&self) -> Result<(), Error> {
        #[cfg(not(target_os = "linux"))]
        return match self.entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.into()),
        };
        #[cfg(target_os = "linux")]
        linux::shared().delete(&self.service, &self.name)
    }
}
