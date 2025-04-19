//! PocketTransfer v1. Binary frames are raw bytes on one reliable ordered channel.
//! Acknowledgements report bytes written, not merely queued for transmission.
use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{Context, Result, bail, ensure};
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};
use webrtc::data_channel::data_channel_message::DataChannelMessage;

use crate::{Command, session::Channel};

const FRAME: u64 = 16 * 1024;
const WINDOW: u64 = 1024 * 1024;
const ACK_INTERVAL: u64 = 128 * 1024;
const CONTROL_LIMIT: usize = 4096;
const MAX_SIZE: u64 = (1 << 53) - 1;
const STALL: Duration = Duration::from_secs(90);

#[derive(Serialize, Deserialize)]
struct Control {
    v: u8,
    id: String,
    #[serde(flatten)]
    body: Body,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Body {
    Offer { name: String, size: u64, frame: u64 },
    Ready { offset: u64 },
    Ack { offset: u64 },
    Finish { digest: String },
    Verified { digest: String },
    Complete { saved: bool },
    Cancel,
    Error,
}

fn valid_file(name: &str, size: u64) -> Result<()> {
    ensure!(size <= MAX_SIZE, "File too large for browser protocol");
    let unsafe_character = |c| {
        matches!(c,
            '/' | '\\' | '\0'..='\x1f' | '\x7f' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
        )
    };
    ensure!(
        !name.trim().is_empty()
            && name.encode_utf16().count() <= 255
            && !matches!(name, "." | "..")
            && !name.contains(unsafe_character),
        "Invalid file name"
    );
    Ok(())
}

fn decode(data: &[u8], id: Option<&str>) -> Result<Control> {
    ensure!(data.len() <= CONTROL_LIMIT, "Oversized control message");
    let control: Control = serde_json::from_slice(data).context("Invalid transfer message")?;
    ensure!(
        control.v == 1
            && control.id.len() == 32
            && control
                .id
                .bytes()
                .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
            && id.is_none_or(|id| control.id == id),
        "Invalid transfer identity"
    );
    match control.body {
        Body::Cancel => bail!("Peer cancelled the transfer"),
        Body::Error => bail!("Peer reported a transfer error"),
        _ => Ok(control),
    }
}

impl Channel {
    async fn send_control(&self, id: &str, body: Body) -> Result<()> {
        let text = serde_json::to_string(&Control {
            v: 1,
            id: id.to_owned(),
            body,
        })?;
        ensure!(text.len() <= CONTROL_LIMIT, "Control message too large");
        timeout(STALL, self.dc.send_text(text))
            .await
            .context("Send timed out")??;
        Ok(())
    }

    async fn next(&mut self) -> Result<DataChannelMessage> {
        timeout(STALL, self.messages.recv())
            .await
            .context("Transfer stalled. Start over.")?
            .flatten()
            .context("Peer disconnected. CLI transfers cannot resume. Start over.")
    }

    async fn control(&mut self, id: Option<&str>) -> Result<Control> {
        let message = self.next().await?;
        ensure!(message.is_string, "Expected a control message");
        decode(&message.data, id)
    }
}

pub enum Job {
    Send {
        source: File,
        name: String,
        size: u64,
    },
    Receive {
        path: PathBuf,
        limit: u64,
    },
}

impl Job {
    pub async fn prepare(command: Command) -> Result<(Self, Option<String>)> {
        match command {
            Command::Send { path } => {
                let name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .context("Expected a UTF-8 file name")?
                    .to_owned();
                ensure!(
                    tokio::fs::metadata(&path).await?.is_file(),
                    "Source must be a regular file"
                );
                let source = File::open(path).await?;
                let metadata = source.metadata().await?;
                ensure!(metadata.is_file(), "Source must be a regular file");
                let size = metadata.len();
                valid_file(&name, size)?;
                Ok((Self::Send { source, name, size }, None))
            }
            Command::Receive {
                code,
                path,
                max_bytes,
            } => {
                let code = code.replace(['-', ' '], "");
                ensure!(
                    code.len() == 8 && code.bytes().all(|c| c.is_ascii_digit()),
                    "Expected an eight-digit code"
                );
                check_destination(&path)?;
                Ok((
                    Self::Receive {
                        path,
                        limit: max_bytes.unwrap_or(MAX_SIZE),
                    },
                    Some(code),
                ))
            }
        }
    }

    pub async fn run(self, mut channel: Channel) -> Result<()> {
        match self {
            Job::Send { source, name, size } => send(&mut channel, source, name, size).await,
            Job::Receive { path, limit } => receive(&mut channel, path, limit).await,
        }
    }
}

fn check_destination(path: &Path) -> Result<&Path> {
    match path.symlink_metadata() {
        Ok(_) => bail!("Output already exists. Choose a new path."),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    ensure!(dir.is_dir(), "Destination directory must already exist");
    Ok(dir)
}

fn temporary(path: &Path) -> Result<NamedTempFile> {
    tempfile::Builder::new()
        .prefix(".pockettransfer-")
        .tempfile_in(check_destination(path)?)
        .context("Cannot create temporary file in destination directory")
}

async fn send(channel: &mut Channel, mut source: File, name: String, size: u64) -> Result<()> {
    let id = format!("{:032x}", rand::random::<u128>());
    channel
        .send_control(
            &id,
            Body::Offer {
                name,
                size,
                frame: FRAME,
            },
        )
        .await?;
    eprintln!("Waiting for receiver…");
    ensure!(
        matches!(
            channel.control(Some(&id)).await?.body,
            Body::Ready { offset: 0 }
        ),
        "Expected ready at offset zero"
    );
    let mut hash = Sha256::new();
    let (mut sent, mut ack) = (0u64, 0u64);
    loop {
        while sent < size {
            let len = FRAME.min(size - sent);
            if sent + len - ack > WINDOW {
                break;
            }
            let mut bytes = vec![0; len as usize];
            source
                .read_exact(&mut bytes)
                .await
                .context("Cannot read source. Did it change?")?;
            hash.update(&bytes);
            let n = timeout(STALL, channel.dc.send(&Bytes::from(bytes)))
                .await
                .context("Send timed out")??;
            ensure!(n == len as usize, "Incomplete frame");
            sent += len;
        }
        if sent == size {
            break;
        }
        ack = next_ack(channel, &id, ack, sent).await?;
        progress(ack, size);
    }
    ensure!(
        source.metadata().await?.len() == size,
        "Source size changed while sending"
    );
    let digest = format!("{:x}", hash.finalize());
    channel
        .send_control(
            &id,
            Body::Finish {
                digest: digest.clone(),
            },
        )
        .await?;
    while ack < size {
        ack = next_ack(channel, &id, ack, sent).await?;
        progress(ack, size);
    }
    ensure!(
        matches!(channel.control(Some(&id)).await?.body, Body::Verified {digest: received} if received == digest),
        "Receiver did not verify the SHA-256 digest"
    );
    let Body::Complete { saved } = channel.control(Some(&id)).await?.body else {
        bail!("Missing final receipt");
    };
    println!("SHA-256: {digest}");
    if saved {
        println!("Receiver verified and saved {size} bytes.");
    } else {
        println!("Receiver verified {size} bytes. Ready to download, saving is unconfirmed.");
    }
    Ok(())
}

async fn next_ack(channel: &mut Channel, id: &str, previous: u64, sent: u64) -> Result<u64> {
    let Body::Ack { offset } = channel.control(Some(id)).await?.body else {
        bail!("Expected acknowledgement");
    };
    ensure!(
        offset > previous && offset <= sent,
        "Invalid acknowledged offset"
    );
    Ok(offset)
}

fn progress(bytes: u64, size: u64) {
    if bytes.is_multiple_of(4 * WINDOW) || bytes == size {
        eprintln!("{bytes}/{size} bytes");
    }
}

async fn receive(channel: &mut Channel, path: PathBuf, limit: u64) -> Result<()> {
    let Control { id, body, .. } = channel.control(None).await?;
    let Body::Offer { name, size, frame } = body else {
        bail!("Expected a file offer");
    };
    valid_file(&name, size)?;
    ensure!((1024..=FRAME).contains(&frame), "Invalid frame size");
    ensure!(size <= limit, "Offered file exceeds --max-bytes");
    eprintln!("Receiving {name:?} ({size} bytes)");
    let temp = temporary(&path)?;
    let mut file = File::from_std(temp.reopen()?);
    let mut hash = Sha256::new();
    let (mut offset, mut ack) = (0u64, 0u64);
    channel.send_control(&id, Body::Ready { offset: 0 }).await?;
    while offset < size {
        let msg = channel.next().await?;
        if msg.is_string {
            decode(&msg.data, Some(&id))?;
            bail!("Unexpected control message before end of file");
        }
        let len = msg.data.len() as u64;
        ensure!(len == frame.min(size - offset), "Invalid binary frame size");
        file.write_all(&msg.data).await?;
        hash.update(&msg.data);
        offset += len;
        if offset == size || offset - ack >= ACK_INTERVAL {
            file.flush().await?;
            ack = offset;
            channel.send_control(&id, Body::Ack { offset }).await?;
            progress(offset, size);
        }
    }
    let digest = format!("{:x}", hash.finalize());
    ensure!(
        matches!(channel.control(Some(&id)).await?.body, Body::Finish {digest: expected} if expected == digest),
        "SHA-256 mismatch or missing end of file"
    );
    file.sync_all().await?;
    drop(file);
    // Never derive a local path from the sender's name. Recheck no-clobber
    // at publication, even if a new file appeared during the transfer.
    temp.persist_noclobber(&path)
        .context("Could not publish verified file without overwriting")?;
    println!("Saved {size} bytes to {path:?}\nSHA-256: {digest}");
    channel.send_control(&id, Body::Verified { digest }).await?;
    channel
        .send_control(&id, Body::Complete { saved: true })
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_names_and_protocol_confusion() {
        for bad in ["..", "", "a/b", "a\\b", "a\nb", "a\u{202e}b"] {
            assert!(valid_file(bad, 0).is_err());
        }
        assert!(valid_file("café.png", MAX_SIZE).is_ok());
        assert!(valid_file("x", MAX_SIZE + 1).is_err());
        let message =
            br#"{"v":1,"kind":"ready","id":"0123456789abcdef0123456789abcdef","offset":0}"#;
        assert!(decode(message, Some("0123456789abcdef0123456789abcdef")).is_ok());
        assert!(decode(message, Some("other")).is_err());
        assert!(decode(&[0; CONTROL_LIMIT + 1], None).is_err());
    }

    #[test]
    fn publication_protects_existing_and_racing_files_and_cleans_up() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new-file");
        let temp = temporary(&path).unwrap();
        std::fs::write(&path, b"kept").unwrap();
        assert!(temporary(&path).is_err());
        assert!(temp.persist_noclobber(&path).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"kept");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
