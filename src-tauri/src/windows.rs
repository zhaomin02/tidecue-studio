use std::io;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, HANDLE};
use windows_sys::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

pub fn hide(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW);
}

pub fn startup_error(message: &str) {
    let title: Vec<u16> = "潮汐直播台".encode_utf16().chain([0]).collect();
    let body: Vec<u16> = message.encode_utf16().chain([0]).collect();
    unsafe { MessageBoxW(null_mut(), body.as_ptr(), title.as_ptr(), MB_ICONERROR | MB_OK) };
}

pub struct OwnedJob(usize);

impl OwnedJob {
    pub fn new() -> io::Result<Self> {
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = Self(handle as usize);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = unsafe {
            SetInformationJobObject(job.handle(), JobObjectExtendedLimitInformation,
                (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                std::mem::size_of_val(&limits) as u32)
        };
        if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(job) }
    }

    fn handle(&self) -> HANDLE {
        self.0 as HANDLE
    }

    pub fn assign(&self, child: &Child) -> io::Result<()> {
        let ok = unsafe { AssignProcessToJobObject(self.handle(), child.as_raw_handle()) };
        if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
    }

    pub fn terminate(&self) {
        unsafe { TerminateJobObject(self.handle(), 1) };
    }
}

impl Drop for OwnedJob {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.handle()) };
    }
}

pub fn vault(action: &str, input: &mut [u8]) -> io::Result<Vec<u8>> {
    let source = CRYPT_INTEGER_BLOB { cbData: input.len() as u32, pbData: input.as_mut_ptr() };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let result = unsafe {
        match action {
            "seal" => CryptProtectData(&source, null(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output),
            "open" => CryptUnprotectData(&source, null_mut(), null(), null(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut output),
            _ => return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid action")),
        }
    };
    if result == 0 || output.pbData.is_null() {
        return Err(io::Error::last_os_error());
    }
    let data = unsafe { std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize) };
    let bytes = data.to_vec();
    data.fill(0);
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn vault_roundtrip_is_not_plaintext() {
        let mut sample = b"tidecue-test-credential".to_vec();
        let mut blob = super::vault("seal", &mut sample).unwrap();
        assert!(!blob.windows(sample.len()).any(|value| value == sample));
        assert_eq!(super::vault("open", &mut blob).unwrap(), sample);
    }

    #[test]
    fn job_terminates_owned_child() {
        use std::process::{Command, Stdio};
        let job = super::OwnedJob::new().unwrap();
        let mut command = Command::new("ping.exe");
        super::hide(&mut command);
        let mut child = command.args(["127.0.0.1", "-n", "20"]).stdout(Stdio::null()).spawn().unwrap();
        job.assign(&child).unwrap();
        job.terminate();
        assert!(!child.wait().unwrap().success());
    }
}
