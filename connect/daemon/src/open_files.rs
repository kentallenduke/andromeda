use std::{io, sync::Mutex};

// Leave room for sockets, the runtime, and other daemon files.
pub const HEADROOM: usize = 128;
static RESERVED: Mutex<usize> = Mutex::new(0);

pub fn limit() -> io::Result<libc::rlimit> {
    let mut limit = std::mem::MaybeUninit::uninit();
    // SAFETY: getrlimit initializes the struct on success.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, limit.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { limit.assume_init() })
}

#[derive(Default)]
pub struct Reservation(usize);

impl Reservation {
    pub fn resize(&mut self, count: usize) -> io::Result<()> {
        let mut reserved = RESERVED.lock().unwrap();
        let total = *reserved - self.0 + count;
        if count > self.0 && (total + HEADROOM) as libc::rlim_t > limit()?.rlim_cur {
            return Err(io::Error::from_raw_os_error(libc::EMFILE));
        }
        *reserved = total;
        self.0 = count;
        Ok(())
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        *RESERVED.lock().unwrap() -= self.0;
    }
}

pub fn exhausted(error: &(dyn std::error::Error + 'static)) -> bool {
    error
        .downcast_ref::<io::Error>()
        .is_some_and(|error| matches!(error.raw_os_error(), Some(libc::EMFILE | libc::ENFILE)))
}

#[cfg(test)]
pub fn test_subprocess(test: &str, soft: libc::rlim_t, hard: libc::rlim_t) -> std::process::Output {
    use std::{os::unix::process::CommandExt, process::Command};

    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .args(["--exact", test, "--nocapture"])
        .env("ANDROMEDA_TEST_NOFILE_CHILD", "1");
    let limit = libc::rlimit {
        rlim_cur: soft,
        rlim_max: hard,
    };
    // SAFETY: the child only sets its own limit before exec.
    unsafe {
        command.pre_exec(move || {
            if libc::setrlimit(libc::RLIMIT_NOFILE, &limit) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let output = command.output().unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    output
}
