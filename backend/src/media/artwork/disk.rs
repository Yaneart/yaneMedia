use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    time::SystemTime,
};

#[derive(Default)]
struct Index {
    entries: IndexMap<String, (PathBuf, u64, String)>,
    used: u64,
    last: Option<SystemTime>,
    ready: bool,
}
pub(super) struct Disk {
    root: PathBuf,
    index: Arc<tokio::sync::Mutex<Index>>,
    limit: u64,
}
pub(super) enum Action {
    Get,
    Put(Image),
    Touch,
    Delete,
}
impl Disk {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            root,
            index: Default::default(),
            limit: 10_000_000_000,
        }
    }
    // One owner per directory. Finish atomic replacement and accounting even on disconnect.
    pub(super) async fn run(&self, url: &str, action: Action) -> Option<Image> {
        let key = Sha256::digest(url)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let root = self.root.clone();
        let mut index = self.index.clone().lock_owned().await;
        let limit = self.limit;
        match tokio::task::spawn_blocking(move || {
            if !index.ready {
                index.restore(&root, limit)?
            }
            index.apply(root, key, action, limit)
        })
        .await
        {
            Ok(Ok(image)) => image,
            _ => {
                eprintln!("Artwork disk cache unavailable");
                None
            }
        }
    }
}
impl Index {
    fn restore(&mut self, root: &PathBuf, limit: u64) -> io::Result<()> {
        fs::create_dir_all(root)?;
        if fs::symlink_metadata(root)?.file_type().is_symlink() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut found = vec![];
        for file in fs::read_dir(root)? {
            let file = file?;
            if !file.file_type()?.is_file() {
                continue;
            }
            let name = file.file_name();
            let Some(name) = name.to_str() else { continue };
            if name == "pending.tmp" {
                fs::remove_file(file.path())?;
                continue;
            }
            let mut parts = name.split('.');
            let (Some(key), Some(len), Some(ext), None) =
                (parts.next(), parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            let mime = format!("image/{ext}");
            if key.len() != 64
                || !key
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                || !supported(&mime)
                || !len.bytes().all(|b| b.is_ascii_digit())
            {
                continue;
            }
            let meta = file.metadata()?;
            if meta.len() == 0 || meta.len() > MAX as u64 || len.parse().ok() != Some(meta.len()) {
                fs::remove_file(file.path())?;
                continue;
            }
            found.push((
                meta.modified()?,
                key.to_owned(),
                (file.path(), meta.len(), mime),
            ));
        }
        found.sort_by_key(|entry| entry.0);
        *self = Self::default();
        for (time, key, entry) in found {
            self.remove(&key)?;
            self.used += entry.1;
            self.entries.insert(key, entry);
            self.last = Some(time);
        }
        self.trim(limit)?;
        self.ready = true;
        Ok(())
    }
    fn remove(&mut self, key: &str) -> io::Result<()> {
        if let Some((path, size, _)) = self.entries.get(key) {
            if let Err(e) = fs::remove_file(path)
                && e.kind() != io::ErrorKind::NotFound
            {
                return Err(e);
            }
            self.used -= size;
            self.entries.shift_remove(key);
        }
        Ok(())
    }
    fn trim(&mut self, limit: u64) -> io::Result<()> {
        while self.used > limit {
            self.remove(&self.entries.first().unwrap().0.clone())?;
        }
        Ok(())
    }
    fn apply(
        &mut self,
        root: PathBuf,
        key: String,
        action: Action,
        limit: u64,
    ) -> io::Result<Option<Image>> {
        let mut result = None;
        let get = matches!(action, Action::Get);
        match action {
            Action::Delete => {
                self.remove(&key)?;
                return Ok(None);
            }
            Action::Put(image) => {
                let size = image.bytes.len() as u64;
                if size > limit {
                    return Ok(None);
                }
                self.remove(&key)?;
                self.trim(limit - size)?;
                let path = root.join(format!("{key}.{size}.{}", &image.mime[6..]));
                let tmp = root.join("pending.tmp");
                let mut f = File::create_new(&tmp)?;
                if let Err(e) = f
                    .write_all(&image.bytes)
                    .and_then(|_| fs::rename(&tmp, &path))
                {
                    fs::remove_file(tmp)?;
                    return Err(e);
                }
                self.entries.insert(key.clone(), (path, size, image.mime));
                self.used += size;
            }
            Action::Get | Action::Touch => {}
        }
        if let Some((path, size, mime)) = self.entries.get(&key) {
            let file = File::options()
                .read(true)
                .custom_flags(
                    (rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK).bits() as i32,
                )
                .open(path);
            let Ok(file) = file else {
                self.remove(&key)?;
                return Ok(None);
            };
            if get {
                let mut bytes = vec![];
                (&file).take(size + 1).read_to_end(&mut bytes)?;
                if bytes.len() as u64 != *size {
                    self.remove(&key)?;
                    return Ok(None);
                }
                result = Some(Image {
                    bytes: bytes.into(),
                    mime: mime.clone(),
                });
            }
            let now = SystemTime::now();
            let time = self
                .last
                .and_then(|t| t.checked_add(Duration::from_millis(1)))
                .unwrap_or(now)
                .max(now);
            file.set_modified(time)?;
            self.last = Some(time);
            let entry = self.entries.shift_remove(&key).unwrap();
            self.entries.insert(key, entry);
        }
        Ok(result)
    }
}

#[tokio::test]
async fn restore_and_evict_least_recently_used() {
    let dir = std::env::temp_dir().join(format!("artwork-{:x}", getrandom::u64().unwrap()));
    let disk = || Disk {
        limit: 6,
        ..Disk::new(dir.clone())
    };
    let image = || {
        Action::Put(Image {
            bytes: Bytes::from_static(b"abc"),
            mime: "image/png".into(),
        })
    };
    let cache = disk();
    cache.run("a", image()).await;
    cache.run("b", image()).await;
    cache.run("a", Action::Touch).await;
    fs::write(dir.join("pending.tmp"), "interrupted").unwrap();
    fs::write(dir.join("unrelated"), "keep").unwrap();
    let restored = disk();
    restored.run("c", image()).await;
    assert!(restored.run("b", Action::Get).await.is_none());
    for key in ["a", "c"] {
        assert_eq!(restored.run(key, Action::Get).await.unwrap().bytes, "abc");
    }
    assert!(!dir.join("pending.tmp").exists());
    assert!(dir.join("unrelated").exists());
    fs::remove_dir_all(dir).unwrap();
}
