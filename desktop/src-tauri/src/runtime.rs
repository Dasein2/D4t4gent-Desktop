use std::{
    env, fs,
    io::{self, BufRead, BufReader, Write},
    mem::size_of,
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    ptr::{null, null_mut},
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree, HANDLE},
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
    System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
};

pub fn secret() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other("random"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

// User-scoped DPAPI. An unreadable key is an error, never permission to replace it.
fn protect(data: &[u8], encrypt: bool) -> io::Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: data.len() as u32,
        pbData: data.as_ptr() as *mut _,
    };
    let mut output: CRYPT_INTEGER_BLOB = unsafe { std::mem::zeroed() };
    unsafe {
        let ok = if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let value = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData as _);
        Ok(value)
    }
}

fn user_key(dir: &Path, data: &Path) -> io::Result<String> {
    let path = dir.join("master.dpapi");
    match fs::read(&path) {
        Ok(bytes) => {
            let value = protect(&bytes, false)?;
            if value.len() != 64 || !value.iter().all(u8::is_ascii_hexdigit) {
                return Err(io::Error::other("invalid key"));
            }
            String::from_utf8(value).map_err(io::Error::other)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if [
                "connections.json",
                "model-provider-secrets.json",
                "model-key.json",
            ]
            .iter()
            .any(|p| data.join(p).exists())
            {
                return Err(io::Error::other("missing key"));
            }
            let value = secret()?;
            let tmp = dir.join("master.new");
            fs::write(&tmp, protect(value.as_bytes(), true)?)?;
            fs::rename(tmp, path)?;
            Ok(value)
        }
        Err(e) => Err(e),
    }
}

struct Job(HANDLE);
// The handle is owned by this struct only. Windows job handles may cross threads.
unsafe impl Send for Job {}
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}
impl Job {
    fn attach(child: &Child) -> io::Result<Self> {
        unsafe {
            let handle = CreateJobObjectW(null(), null());
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Job(handle);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) == 0
                || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }
    }
}

pub struct Runtime {
    child: Child,
    _job: Job,
}
impl Runtime {
    pub fn launch(
        root: PathBuf,
        dir: &Path,
        storage: &crate::locations::Storage,
        token: &str,
        mut event: impl FnMut(serde_json::Value) + Send + 'static,
    ) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        fs::create_dir_all(&storage.data)?;
        let key = user_key(dir, &storage.data)?;
        let mut cmd = Command::new(root.join("node.exe"));
        // Tauri may return a verbatim Windows resource path. Node's CLI resolves a
        // relative entry reliably even for directories with Unicode and spaces.
        cmd.current_dir(&root)
            .arg("dist/desktop/server.js")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(0x08000000)
            .env_clear();
        for name in [
            "SystemRoot",
            "WINDIR",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
            "PATHEXT",
            "COMSPEC",
            "HOMEDRIVE",
            "HOMEPATH",
            "NUMBER_OF_PROCESSORS",
        ] {
            if let Some(v) = env::var_os(name) {
                cmd.env(name, v);
            }
        }
        cmd.env(
            "PATH",
            env::join_paths([
                root.clone(),
                PathBuf::from(env::var_os("SystemRoot").unwrap_or_default()).join("System32"),
            ])
            .map_err(io::Error::other)?,
        )
        .env("DATA_AGENT_DATA_DIR", &storage.data)
        .env("NODE_COMPILE_CACHE", &storage.cache);
        let mut child = cmd.spawn()?;
        let job = match Job::attach(&child) {
            Ok(job) => job,
            Err(e) => {
                let _ = child.kill();
                return Err(e);
            }
        };
        let output = child.stdout.take().unwrap();
        writeln!(
            child.stdin.as_mut().unwrap(),
            "{}",
            serde_json::json!({"key":key,"token":token})
        )?;
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                if let Some(json) = line.strip_prefix("D4 ") {
                    if let Ok(value) = serde_json::from_str(json) {
                        event(value);
                    }
                }
            }
            event(serde_json::json!({"error":"closed"}));
        });
        Ok(Self { child, _job: job })
    }

    pub fn stop(&mut self) {
        self.child.stdin.take();
        let until = Instant::now() + Duration::from_secs(4);
        while Instant::now() < until {
            if !matches!(self.child.try_wait(), Ok(None)) {
                return;
            }
            thread::sleep(Duration::from_millis(40));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn user_key_survives_restart_and_fails_closed() {
        let dir = env::temp_dir().join(secret().unwrap());
        fs::create_dir(&dir).unwrap();
        let data = dir.join("separate");
        let key = user_key(&dir, &data).unwrap();
        assert_eq!(user_key(&dir, &data).unwrap(), key);
        let path = dir.join("master.dpapi");
        assert_ne!(fs::read(&path).unwrap(), key.as_bytes());
        fs::write(&path, b"corrupt").unwrap();
        assert!(user_key(&dir, &data).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"corrupt");
        fs::remove_file(path).unwrap();
        fs::create_dir(&data).unwrap();
        fs::write(data.join("connections.json"), b"[]").unwrap();
        assert!(user_key(&dir, &data).is_err());
        fs::remove_file(data.join("connections.json")).unwrap();
        fs::remove_dir(data).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
