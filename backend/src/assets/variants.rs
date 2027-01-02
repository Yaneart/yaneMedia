pub(crate) mod vips;

use super::regular;
use rustix::fs::{AtFlags, CWD, Mode, OFlags, linkat, openat};
use std::{
    fs::File,
    io::{self, Read, Write},
    os::{fd::AsRawFd, unix::fs::MetadataExt},
};
use tokio::{sync::Semaphore, task::spawn_blocking};

pub(super) struct Variant {
    pub suffix: String,
    width: i32,
    height: i32,
    encoding: &'static std::ffi::CStr,
}

pub(super) const WIDTHS: [(&str, &str, &[&str]); 3] = [
    ("poster", "card-v1", &["192", "384", "512"]),
    ("backdrop", "player-v1", &["640", "1280", "1920", "2560"]),
    (
        "backdrop",
        "hero-v1",
        &["640", "960", "1280", "1920", "2560", "2880"],
    ),
];

pub(super) fn resolve(kind: &str, profile: &str, width: Option<&str>) -> Option<Variant> {
    let backdrop = c".webp[Q=76,effort=4,keep=none]";
    let (suffix, width, height, encoding) = match (kind, profile, width) {
        ("backdrop", "card", None) => ("card-v1".into(), 960, 540, backdrop),
        ("poster", "telegram-v1.jpg", None) => (
            "telegram-v1".into(),
            640,
            960,
            c".jpg[Q=86,optimize-coding,subsample-mode=on,keep=none]",
        ),
        (_, _, Some(w)) => {
            if !WIDTHS
                .iter()
                .any(|&(k, p, widths)| k == kind && p == profile && widths.contains(&w))
            {
                return None;
            }
            let encoding = match profile {
                "card-v1" => c".webp[Q=78,effort=2,keep=none]",
                "player-v1" => backdrop,
                "hero-v1" => c".webp[Q=86,effort=4,smart-subsample,keep=none]",
                _ => return None,
            };
            (
                format!("{profile}-{w}"),
                w.parse().ok()?,
                100_000_000,
                encoding,
            )
        }
        _ => return None,
    };
    Some(Variant {
        suffix,
        width,
        height,
        encoding,
    })
}

fn cached(dir: &File, name: &str) -> io::Result<Option<File>> {
    match regular(dir, name) {
        Ok(file) => Ok(Some(file)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(io::ErrorKind::NotFound.into()),
    }
}

impl Variant {
    pub fn jpeg(&self) -> bool {
        self.suffix == "telegram-v1"
    }

    pub async fn open(self, dir: File, mut source: File, key: String) -> io::Result<File> {
        static ENCODERS: Semaphore = Semaphore::const_new(4);
        let ext = if self.jpeg() { "jpg" } else { "webp" };
        let name = format!("{key}.{}.{ext}", self.suffix);
        if let Some(file) = cached(&dir, &name)? {
            return Ok(file);
        }

        let permit = ENCODERS.acquire().await.unwrap();
        spawn_blocking(move || {
            let _permit = permit;
            source.lock()?;
            if let Some(file) = cached(&dir, &name)? {
                return Ok(file);
            }
            // Anonymous until complete. Even SIGKILL leaves no temporary name.
            let mut tmp = File::from(openat(
                &dir,
                ".",
                OFlags::TMPFILE | OFlags::WRONLY | OFlags::CLOEXEC,
                Mode::from_raw_mode(0o666),
            )?);
            let mut bytes = Vec::new();
            // Normalized originals are at most 3840x2160. Bound reads even
            // if a damaged file grows while the encoder has it open.
            const MAX: u64 = 64 * 1024 * 1024;
            (&mut source).take(MAX + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > MAX
                || !(bytes.starts_with(b"\x89PNG\r\n\x1a\n")
                    || bytes.starts_with(&[0xff, 0xd8, 0xff])
                    || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP")))
            {
                return Err(io::Error::other("invalid source image"));
            }
            tmp.write_all(&vips::encode(&self, &bytes)?)?;
            let current = regular(&dir, &key)?.metadata()?;
            let original = source.metadata()?;
            if (current.dev(), current.ino()) != (original.dev(), original.ino()) {
                return Err(io::ErrorKind::NotFound.into());
            }
            let fd = format!("/proc/self/fd/{}", tmp.as_raw_fd());
            match linkat(CWD, fd, &dir, &name, AtFlags::SYMLINK_FOLLOW) {
                Ok(()) | Err(rustix::io::Errno::EXIST) => (),
                Err(e) => return Err(e.into()),
            }
            cached(&dir, &name)?.ok_or_else(|| io::ErrorKind::NotFound.into())
        })
        .await?
    }
}
