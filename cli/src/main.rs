mod session;
mod transfer;

use std::{path::PathBuf, time::Duration};

use anyhow::{Context, Result, anyhow};
use clap::{Parser, Subcommand};
use tokio::time::timeout;

#[derive(Parser)]
#[command(version, about)]
struct Args {
    /// Signaling service origin. Use HTTPS outside a trusted local network.
    #[arg(long, global = true, default_value = "http://127.0.0.1:5000")]
    server: String,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Send one file after approving the incoming pairing request.
    Send { path: PathBuf },
    /// Accept one file into a new local path without overwriting existing files.
    Receive {
        code: String,
        path: PathBuf,
        /// Reject an offer larger than this number of bytes.
        #[arg(long)]
        max_bytes: Option<u64>,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    let (job, code) = transfer::Job::prepare(args.command).await?;
    let mut socket = session::Socket::connect(&args.server).await?;
    let outcome = tokio::select! {
        result = run(job, code.as_deref(), &mut socket) => result,
        _ = cancelled() => Err(anyhow!("Transfer interrupted")),
    };
    let _ = timeout(Duration::from_secs(2), socket.leave()).await;
    outcome
}

async fn cancelled() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).expect("install SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}

async fn run(job: transfer::Job, code: Option<&str>, socket: &mut session::Socket) -> Result<()> {
    let pc = socket.pair(code).await?;
    let channel = timeout(
        Duration::from_secs(30),
        socket.negotiate(&pc, code.is_none()),
    )
    .await
    .context("WebRTC connection timed out. Check STUN/TURN and retry")??;
    let result = tokio::select! {
        biased;
        result = job.run(channel) => result,
        err = socket.monitor(&pc) => err,
    };
    // The sender leaves only after consuming the final receipt. Keep SCTP
    // open briefly on the receiver so a close cannot race that receipt.
    if result.is_ok() && code.is_some() {
        let _ = timeout(Duration::from_secs(4), socket.monitor(&pc)).await;
    }
    let _ = timeout(Duration::from_secs(2), pc.close()).await;
    result
}
