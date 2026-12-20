use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::{fs::OpenOptions, os::windows::fs::MetadataExt};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
};
#[cfg(windows)]
use windows::Win32::Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Storage {
    pub data: PathBuf,
    pub cache: PathBuf,
    pub exports: PathBuf,
}

#[derive(Default, Serialize, Deserialize)]
pub struct Config {
    active: Option<Storage>,
    pending: Option<Storage>,
}

impl Storage {
    pub fn defaults(home: &Path) -> Self {
        Self {
            data: home.join("data"),
            #[cfg(windows)]
            cache: home.join("cache"),
            #[cfg(target_os = "macos")]
            cache: dirs::cache_dir()
                .map(|p| p.join("D4t4gent"))
                .unwrap_or_else(|| home.join("cache")),
            exports: dirs::download_dir().unwrap_or_else(|| home.join("exports")),
        }
    }

    pub fn webview(&self) -> PathBuf {
        self.cache.join("webview")
    }
}

#[cfg(windows)]
pub fn default_program(home: &Path) -> PathBuf {
    home.parent().unwrap().join("Programs").join("D4t4gent")
}

fn safe_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        && !matches!(
            stem.as_str(),
            "AUX" | "CON" | "PRN" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && "0123456789¹²³".contains(stem.chars().last().unwrap()))
}

#[cfg(target_os = "macos")]
fn ordinary(meta: &fs::Metadata) -> bool {
    !meta.file_type().is_symlink()
}

#[cfg(windows)]
fn ordinary(meta: &fs::Metadata) -> bool {
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0
}

#[cfg(target_os = "macos")]
pub fn check_path(path: &Path, label: &str, _: usize) -> Result<(), String> {
    use std::{ffi::CString, mem::MaybeUninit, os::unix::ffi::OsStrExt};
    let bad = || format!("{label}请选择本机上的完整文件夹路径，不能使用链接或相对路径。");
    let text = path.to_str().ok_or_else(bad)?;
    if text.len() > 900
        || !text.starts_with('/')
        || key(path).starts_with("/volumes") && path.components().count() < 4
        || text[1..].split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || part.len() > 255
                || part.chars().any(char::is_control)
        })
    {
        return Err(bad());
    }
    let mut existing = PathBuf::from("/");
    for part in text[1..].split('/') {
        let next = existing.join(part);
        match fs::symlink_metadata(&next) {
            Ok(m) if m.is_dir() && ordinary(&m) => existing = next,
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            _ => return Err(bad()),
        }
    }
    // A missing external volume must not be recreated as a folder on the boot disk.
    if key(path).starts_with("/volumes") && existing.components().count() < 3 {
        return Err(bad());
    }
    let name = CString::new(existing.as_os_str().as_bytes()).map_err(|_| bad())?;
    let mut stats = MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: name is NUL-terminated and statfs initializes stats on success.
    if unsafe { libc::statfs(name.as_ptr(), stats.as_mut_ptr()) } != 0
        || unsafe { stats.assume_init() }.f_flags & libc::MNT_LOCAL as u32 == 0
    {
        return Err(format!("{label}请选择可用的本地磁盘。"));
    }
    Ok(())
}

#[cfg(windows)]
// Validate each component before following it. Reject device paths, network drives,
// junctions and 8.3 aliases that could bypass the overlap checks.
pub fn check_path(path: &Path, label: &str, max_len: usize) -> Result<(), String> {
    let s = path.to_str().unwrap_or_default();
    let bad = || format!("{label}请选择本地磁盘上的完整文件夹路径，例如 D:\\D4t4gent\\Files。");
    let b = s.as_bytes();
    if b.len() < 4
        || !b[0].is_ascii_alphabetic()
        || &b[1..3] != b":\\"
        || !s[3..].split('\\').all(safe_name)
    {
        return Err(bad());
    }
    if s.encode_utf16().count() > max_len {
        return Err(format!("{label}路径过长，请缩短到 {max_len} 个字符以内。"));
    }
    let drive = windows::core::HSTRING::from(&s[..3]);
    if !matches!(unsafe { GetDriveTypeW(&drive) }, 2 | 3) {
        return Err(format!("{label}所在磁盘不可用，请选择可用的本地磁盘。"));
    }
    let mut current = PathBuf::from(&s[..3]);
    for part in s[3..].split('\\') {
        current.push(part);
        match fs::symlink_metadata(&current) {
            Ok(m) if m.is_dir() && ordinary(&m) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            _ => return Err(format!("{label}不能是文件、链接或无法访问的目录。")),
        }
        if part.contains('~')
            && fs::canonicalize(&current)
                .ok()
                .and_then(|p| p.file_name().map(|n| n.to_owned()))
                .as_deref()
                != current.file_name()
        {
            return Err(format!("{label}请使用完整目录名。"));
        }
    }
    Ok(())
}

fn key(p: &Path) -> PathBuf {
    let name = p.to_string_lossy().to_lowercase();
    // Finder and text entry may use different Unicode representations of
    // the same directory. Compare normalized names, keep the actual spelling.
    #[cfg(target_os = "macos")]
    let name = objc2_foundation::NSString::from_str(&name)
        .precomposedStringWithCanonicalMapping()
        .to_string();
    PathBuf::from(name)
}
fn overlaps(a: &Path, b: &Path) -> bool {
    let (a, b) = (key(a), key(b));
    a.starts_with(&b) || b.starts_with(&a)
}
fn writable(path: &Path, label: &str) -> Result<(), String> {
    let dir = path
        .ancestors()
        .find(|p| p.is_dir())
        .ok_or_else(|| format!("{label}所在磁盘不可用。"))?;
    let probe = dir.join(format!(
        ".d4-{}.tmp",
        crate::runtime::secret().map_err(|e| e.to_string())?
    ));
    File::create_new(&probe)
        .and_then(|f| {
            drop(f);
            fs::remove_file(probe)
        })
        .map_err(|_| format!("{label}没有写入权限或空间不足，请更换文件夹。"))
}
fn empty(path: &Path) -> bool {
    match fs::read_dir(path) {
        Ok(mut entries) => entries.next().is_none(),
        Err(e) => e.kind() == io::ErrorKind::NotFound,
    }
}

#[cfg(windows)]
pub fn check_program(program: &Path, registered: Option<&Path>, home: &Path) -> Result<(), String> {
    check_path(program, "安装位置", 110)?;
    if key(home).starts_with(key(program)) || key(program).starts_with(key(home)) {
        return Err("安装位置不能与用户配置目录重叠。".into());
    }
    if let Some(old) = registered {
        if key(old) != key(program) && overlaps(program, old) {
            return Err("新旧安装位置不能互相包含。".into());
        }
    }
    if !empty(program) {
        if !registered.is_some_and(|p| key(p) == key(program))
            || !program.join("app/D4t4gent.exe").is_file()
            || !program.join("app/runtime/node.exe").is_file()
            || !program.join("Uninstall.exe").is_file()
            || program.join("previous").exists()
            || program.join("pending").exists()
        {
            return Err("安装位置请选空文件夹，或保留当前已安装的位置。".into());
        }
        check_path(&program.join("app"), "原程序目录", 120)?;
        check_path(&program.join("app").join("runtime"), "原程序目录", 130)?;
    }
    if let Some(old) = registered {
        let exe = old.join("app/D4t4gent.exe");
        if exe.exists() && OpenOptions::new().write(true).open(exe).is_err() {
            return Err("请先从系统托盘退出正在运行的 D4t4gent，然后重试。".into());
        }
    }
    writable(program, "安装位置")
}

impl Config {
    pub fn read(home: &Path) -> Result<Self, String> {
        match fs::read(home.join("locations.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "存储位置配置损坏，请检查 locations.json。".into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err("无法读取存储位置配置，请检查文件权限。".into()),
        }
    }
    fn write(&self, home: &Path) -> Result<(), String> {
        let save = || -> io::Result<()> {
            fs::create_dir_all(home)?;
            let tmp = home.join(format!("locations-{}.tmp", crate::runtime::secret()?));
            let mut f = File::create_new(&tmp)?;
            f.write_all(&serde_json::to_vec_pretty(self)?)?;
            f.sync_all()?;
            drop(f);
            fs::rename(tmp, home.join("locations.json"))
        };
        save().map_err(|_| "无法保存路径设置，请检查本机用户目录权限和磁盘空间。".into())
    }
    pub fn active(&self, home: &Path) -> Storage {
        self.active
            .clone()
            .unwrap_or_else(|| Storage::defaults(home))
    }
    pub fn selected(&self, home: &Path) -> Storage {
        self.pending.clone().unwrap_or_else(|| self.active(home))
    }
    pub fn validate(&self, home: &Path, program: &Path, selected: &Storage) -> Result<(), String> {
        let old = self.active(home);
        if overlaps(program, &old.data) || overlaps(program, &old.cache) {
            return Err("安装位置不能与原数据或缓存目录重叠。".into());
        }
        let fields = [
            ("工作台数据", &selected.data),
            ("缓存", &selected.cache),
            ("导出文件", &selected.exports),
        ];
        for (i, &(label, path)) in fields.iter().enumerate() {
            check_path(path, label, 180)?;
            #[cfg(target_os = "macos")]
            if (path != &old.data && key(path) == key(&old.data))
                || (path != &old.cache && key(path) == key(&old.cache))
            {
                return Err(format!("{label}请保留原目录的拼写或选择另一个目录。"));
            }
            if key(home).starts_with(key(path))
                || overlaps(path, program)
                || overlaps(path, &home.join("webview"))
                || fields[..i].iter().any(|(_, p)| overlaps(path, p))
            {
                return Err(format!(
                    "{label}与其他位置重叠，请为每一项选择独立的文件夹。"
                ));
            }
            if (i != 0 || key(path) != key(&old.data)) && overlaps(path, &old.data) {
                return Err(format!("{label}不能与原工作台数据目录互相包含。"));
            }
            if i != 1 && overlaps(path, &old.cache) {
                return Err(format!("{label}不能与原缓存目录重叠。"));
            }
            writable(path, label)?;
        }
        if key(&selected.data) != key(&old.data) && !empty(&selected.data) {
            return Err("工作台数据请选空文件夹。不会合并或覆盖已有文件。".into());
        }
        if key(&selected.cache) != key(&old.cache)
            && !empty(&selected.cache)
            && key(&selected.cache) != key(&Storage::defaults(home).cache)
        {
            return Err("缓存请选空文件夹。".into());
        }
        Ok(())
    }
    pub fn schedule(mut self, home: &Path, selected: Storage) -> Result<(), String> {
        let old = self.active(home);
        if self.active.is_none() && old.data.is_dir() {
            self.active = Some(old.clone());
        }
        self.pending = (selected != old).then_some(selected);
        self.write(home)
    }

    // Called only after the single-instance guard, before the webview or Node starts.
    pub fn activate(&mut self, home: &Path, program: &Path) -> Result<Storage, String> {
        let old = self.active(home);
        check_path(&old.data, "工作台数据", 180)?;
        #[cfg(target_os = "macos")]
        {
            check_path(&old.cache, "缓存", 180)?;
            if overlaps(&old.data, program) || overlaps(&old.cache, program) {
                return Err("应用与工作台数据或缓存目录重叠，请将应用移到「应用程序」。".into());
            }
        }
        if self.active.is_some() && !old.data.is_dir() {
            return Err(format!(
                "找不到原工作台数据目录 {}。请检查磁盘连接和访问权限后重试。",
                old.data.display()
            ));
        }
        let Some(next) = self.pending.clone() else {
            return Ok(old);
        };
        self.validate(home, program, &next)?;
        fs::create_dir_all(&next.cache)
            .and_then(|_| fs::create_dir_all(&next.exports))
            .map_err(|_| "无法创建缓存或导出目录，请检查权限和空间。")?;
        if key(&next.data) != key(&old.data)
            && old
                .data
                .try_exists()
                .map_err(|_| "无法读取原工作台数据。")?
        {
            copy_tree(&old.data, &next.data).map_err(|_| {
                "复制工作台数据失败，请检查磁盘空间、权限及目录链接。原数据已保留。"
            })?;
        } else {
            fs::create_dir_all(&next.data).map_err(|_| "无法创建工作台数据目录。")?;
        }
        Config {
            active: Some(next.clone()),
            pending: None,
        }
        .write(home)?;
        Ok(next)
    }
    pub fn discard_pending(&mut self, home: &Path) -> Result<(), String> {
        self.pending = None;
        self.write(home)
    }
}

fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    if !ordinary(&fs::symlink_metadata(from)?) {
        return Err(io::Error::other("link"));
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let source = entry.path();
        let target = to.join(entry.file_name());
        let meta = fs::symlink_metadata(&source)?;
        if !ordinary(&meta) {
            return Err(io::Error::other("link"));
        }
        if meta.is_dir() {
            fs::create_dir(&target)?;
            copy_tree(&source, &target)?;
        } else if meta.is_file() {
            let mut output = File::create_new(target)?;
            let copied = io::copy(&mut File::open(source)?, &mut output)?;
            if copied != meta.len() {
                return Err(io::Error::other("incomplete copy"));
            }
            output.sync_all()?;
        } else {
            return Err(io::Error::other("unexpected file"));
        }
    }
    Ok(())
}

pub fn export_path(dir: &Path, proposed: &Path) -> Option<PathBuf> {
    check_path(dir, "导出目录", 180).ok()?;
    let name = proposed.file_name()?.to_str()?;
    let stem = proposed.file_stem()?.to_str()?;
    let ext = proposed.extension()?.to_str()?;
    if !safe_name(name)
        || !matches!(
            ext.to_ascii_lowercase().as_str(),
            "csv"
                | "xlsx"
                | "json"
                | "html"
                | "svg"
                | "png"
                | "jpg"
                | "jpeg"
                | "pdf"
                | "md"
                | "txt"
                | "sql"
                | "zip"
                | "webp"
                | "tsv"
        )
    {
        return None;
    }
    fs::create_dir_all(dir).ok()?;
    for n in 0..10000 {
        let dest = if n == 0 {
            dir.join(name)
        } else {
            dir.join(format!("{stem} ({n}).{ext}"))
        };
        if fs::symlink_metadata(&dest).is_err_and(|e| e.kind() == io::ErrorKind::NotFound) {
            return Some(dest);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn root() -> PathBuf {
            let root = std::env::temp_dir();
            // /var commonly points to /private/var. On Windows canonicalize
            // adds a verbatim device prefix which the application rejects.
            #[cfg(target_os = "macos")]
            let root = fs::canonicalize(root).unwrap();
            root
        }
        fn new() -> Self {
            let path = Self::root().join(format!(
                "D4 路径 {}",
                &crate::runtime::secret().unwrap()[..12]
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn storage(&self) -> Storage {
            Storage {
                data: self.0.join("我的数据"),
                cache: self.0.join("临时 缓存"),
                exports: self.0.join("报表"),
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            assert_eq!(self.0.parent(), Some(Self::root().as_path()));
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn mac_paths_require_local_directories_without_aliases() {
        let f = Fixture::new();
        let link = f.0.join("alias");
        std::os::unix::fs::symlink(&f.0, &link).unwrap();
        assert!(check_path(&f.0.join("名字 with spaces"), "缓存", 180).is_ok());
        assert!(check_path(&link.join("data"), "缓存", 180).is_err());
        assert!(overlaps(&f.0.join("Café"), &f.0.join("Cafe\u{301}/cache")));
        assert!(!overlaps(&f.0.join("Café"), &f.0.join("Cafe")));
        for invalid in [
            "/",
            "relative",
            "~/Documents",
            "/Users/../test",
            "/./test",
            "//server/files",
            "/Volumes",
            "/Volumes/drive",
            "/volumes/drive",
        ] {
            assert!(
                check_path(Path::new(invalid), "缓存", 180).is_err(),
                "{invalid}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn program_requires_empty_or_registered_install() {
        let f = Fixture::new();
        let home = f.0.join("profile");
        let program = f.0.join("安装 文件");
        check_program(&program, None, &home).unwrap();
        fs::create_dir_all(program.join("app/runtime")).unwrap();
        fs::write(program.join("app/D4t4gent.exe"), b"test").unwrap();
        fs::write(program.join("app/runtime/node.exe"), b"test").unwrap();
        fs::write(program.join("Uninstall.exe"), b"test").unwrap();
        assert!(check_program(&program, None, &home).is_err());
        check_program(&program, Some(&program), &home).unwrap();
        assert!(check_program(&program.join("inside"), Some(&program), &home).is_err());
        for path in [
            r"C:\",
            r"..\dir",
            r"\\server\share",
            r"C:\foo\..",
            r"C:\CON.txt",
            r"C:\bad:ads",
            r"C:\end.",
        ] {
            assert!(
                check_program(Path::new(path), None, &home).is_err(),
                "{path}"
            );
        }
    }
    #[test]
    fn storage_cannot_overlap_or_merge_another_profile() {
        let f = Fixture::new();
        let home = f.0.join("profile");
        let program = f.0.join("app");
        let cfg = Config::default();
        for data in [
            program.join("App"),
            home.clone(),
            home.join("data/b"),
            f.0.join("报表/a"),
            f.0.join("临时 缓存"),
        ] {
            let s = Storage {
                data,
                ..f.storage()
            };
            assert!(cfg.validate(&home, &program, &s).is_err());
        }
        let s = f.storage();
        fs::create_dir_all(&s.data).unwrap();
        fs::write(s.data.join("existing"), b"original").unwrap();
        assert!(cfg.validate(&home, &program, &s).is_err());
        assert_eq!(fs::read(s.data.join("existing")).unwrap(), b"original");
    }
    #[test]
    fn migration_copies_after_exit_and_preserves_original_and_user_key() {
        let f = Fixture::new();
        let home = f.0.join("profile");
        let program = f.0.join("program");
        let s = f.storage();
        let old = Storage::defaults(&home);
        fs::create_dir_all(old.data.join("history")).unwrap();
        fs::write(home.join("master.dpapi"), b"key").unwrap();
        Config::default().schedule(&home, s.clone()).unwrap();
        assert!(!s.data.exists());
        fs::write(old.data.join("history/最后一条.json"), b"saved at quit").unwrap();
        let mut cfg = Config::read(&home).unwrap();
        assert_eq!(cfg.active(&home), old);
        assert_eq!(cfg.selected(&home), s);
        assert_eq!(cfg.activate(&home, &program).unwrap(), s);
        for data in [&old.data, &s.data] {
            assert_eq!(
                fs::read(data.join("history/最后一条.json")).unwrap(),
                b"saved at quit"
            );
        }
        assert_eq!(fs::read(home.join("master.dpapi")).unwrap(), b"key");
        assert!(!s.data.join("master.dpapi").exists());
        assert_eq!(
            Config::read(&home)
                .unwrap()
                .activate(&home, &program)
                .unwrap(),
            s
        );
        fs::rename(&s.data, f.0.join("unavailable")).unwrap();
        assert!(Config::read(&home)
            .unwrap()
            .activate(&home, &program)
            .is_err());
        assert!(!s.data.exists());
    }
    #[test]
    fn late_conflict_preserves_original_selection() {
        let f = Fixture::new();
        let home = f.0.join("profile");
        let s = f.storage();
        Config::default().schedule(&home, s.clone()).unwrap();
        fs::create_dir_all(&s.data).unwrap();
        fs::write(s.data.join("existing"), b"unchanged").unwrap();
        let mut cfg = Config::read(&home).unwrap();
        assert!(cfg.activate(&home, &f.0.join("program")).is_err());
        cfg.discard_pending(&home).unwrap();
        assert_eq!(
            Config::read(&home).unwrap().selected(&home),
            Storage::defaults(&home)
        );
        assert_eq!(fs::read(s.data.join("existing")).unwrap(), b"unchanged");
    }
    #[test]
    fn exports_use_only_basename_and_keep_existing_files() {
        let f = Fixture::new();
        let dir = f.storage().exports;
        #[cfg(windows)]
        let file = Path::new(r"C:\Downloads\报表.csv");
        #[cfg(target_os = "macos")]
        let file = Path::new("/Users/test/Downloads/报表.csv");
        let target = export_path(&dir, file).unwrap();
        assert_eq!(target, dir.join("报表.csv"));
        fs::write(target, b"keep").unwrap();
        assert_eq!(export_path(&dir, file).unwrap(), dir.join("报表 (1).csv"));
        assert!(export_path(&dir, Path::new("unsafe.exe")).is_none());
        assert_eq!(
            export_path(&dir, Path::new("查询 1.sql")),
            Some(dir.join("查询 1.sql"))
        );
        assert!(export_path(&dir, Path::new("bad:stream.txt")).is_none());
    }
}
