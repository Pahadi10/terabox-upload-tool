const { spawn } = require("child_process");

/**
 * 自身のファイル用ストリーミングURLを構築する
 * ご提示いただいた実例に基づく正しいパラメータ構成:
 * path, app_id, clienttype, type, vip, jsToken 等
 */
function buildInternalStreamingUrl({
  host = "www.terabox.com",
  path,
  jsToken,
  app_id = 250528,
  type = "M3U8_FLV_264_480",
  clienttype = 0,
  vip = 0,
  web = 1,
  channel = "dubox"
}) {
  const params = new URLSearchParams({
    app_id: String(app_id),
    web: String(web),
    channel,
    clienttype: String(clienttype),
    type,
    vip: String(vip),
    isplayer: "1",
    esl: "1",
    ehps: "1",
  });

  if (path) {
    params.append("path", path);
  }
  if (jsToken) {
    params.append("jsToken", jsToken);
  }

  return `https://${host}/api/streaming?${params.toString()}`;
}

/**
 * FFmpegを使用してストリーミングURLからファイルにダウンロードする
 */
function downloadWithFfmpeg(streamingUrl, outputPath, options = {}) {
  return new Promise((resolve, reject) => {
    const cookies = options.cookies || "";
    const headers = [
      `User-Agent: ${options.userAgent || "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}`,
      `Referer: https://www.terabox.com/`,
      `Cookie: ${cookies}`
    ].join("\r\n") + "\r\n";

    const args = [
      "-headers", headers,
      "-allowed_extensions", "ALL",
      "-allowed_segment_extensions", "ALL",
      "-extension_picky", "0",
      "-fflags", "+discardcorrupt",
      "-f", "hls",
      "-i", streamingUrl,
      "-c", "copy",
      "-bsf:a", "aac_adtstoasc",
      "-y",
      outputPath
    ];

    console.log("Executing ffmpeg with args:", args.join(" "));

    const ffmpegProcess = spawn("ffmpeg", args);

    ffmpegProcess.stdout.on("data", (data) => {
      if (options.onData) options.onData(data.toString());
    });

    ffmpegProcess.stderr.on("data", (data) => {
      if (options.onError) options.onError(data.toString());
    });

    ffmpegProcess.on("close", (code) => {
      if (code === 0) {
        resolve(true);
      } else {
        reject(new Error(`FFmpeg exited with code ${code}`));
      }
    });

    ffmpegProcess.on("error", (err) => {
      reject(new Error(`Failed to start ffmpeg: ${err.message}. Please ensure ffmpeg is installed and available in PATH.`));
    });
  });
}

module.exports = {
  buildInternalStreamingUrl,
  downloadWithFfmpeg,
};


