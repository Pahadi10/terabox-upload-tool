const TeraboxUploader = require('./lib/index');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

// .env 読み込み
if (fs.existsSync('.env')) {
  const envFile = fs.readFileSync('.env', 'utf8');
  envFile.split('\n').forEach(line => {
    const [key, ...valueParts] = line.split('=');
    if (key && valueParts.length > 0) {
      const value = valueParts.join('=').trim();
      process.env[key.trim()] = value;
      if (value.includes('ndus=')) {
        const match = value.match(/ndus=([^;]+)/);
        if (match && match[1]) process.env.ndus = match[1];
      }
    }
  });
}

const credentials = {
  ndus: process.env.TERABOX_NDUS || process.env.ndus || 'YOUR_NDUS',
  appId: process.env.TERABOX_APPID || process.env.appId || '250528',
  jsToken: process.env.TERABOX_JSTOKEN || process.env.jsToken || 'YOUR_JS_TOKEN',
  bdstoken: process.env.TERABOX_BDSTOKEN || process.env.bdstoken || '',
  browserId: process.env.TERABOX_BROWSERID || process.env.browserId || ''
};

function hasCredentials() {
  return credentials.ndus !== 'YOUR_NDUS' && credentials.jsToken !== 'YOUR_JS_TOKEN';
}

function getUploader() {
  if (!hasCredentials()) {
    console.log('認証情報が未設定です。.env を設定してください。');
    return null;
  }
  return new TeraboxUploader(credentials);
}

function extractFiles(res) {
  return res.files || res.list || res.data?.list || [];
}

function pickName(f) {
  return f.server_filename || f.filename || f.name || '(不明)';
}

// ファイル名 or fs_id を fs_id & path に解決
async function resolveFsId(uploader, arg, dir = '/') {
  if (/^\d+$/.test(arg)) {
    // 数字(fs_id)の場合はファイル一覧をルートから検索してパスを見つける
    const findByFsId = async (currentDir) => {
      const res = await uploader.fetchFileList(currentDir);
      if (!res.success) return null;
      const files = extractFiles(res);
      for (const f of files) {
        if (String(f.fs_id) === String(arg)) {
          return { fsId: String(f.fs_id), name: pickName(f), path: f.path || `${currentDir === '/' ? '' : currentDir}/${pickName(f)}` };
        }
        if (f.isdir === 1 || f.isdir === '1') {
          const subDir = f.path || `${currentDir === '/' ? '' : currentDir}/${pickName(f)}`;
          const found = await findByFsId(subDir);
          if (found) return found;
        }
      }
      return null;
    };
    const found = await findByFsId('/');
    if (found) return found;
    return { fsId: arg, name: null, path: `/${arg}` };
  }

  let targetDir = dir;
  let targetName = arg;

  if (arg.startsWith('/')) {
    const lastSlash = arg.lastIndexOf('/');
    targetDir = lastSlash === 0 ? '/' : arg.substring(0, lastSlash);
    targetName = arg.substring(lastSlash + 1);
  }

  const res = await uploader.fetchFileList(targetDir);
  if (!res.success) return null;

  const files = extractFiles(res);
  const hit = files.find(f => pickName(f) === targetName);
  if (!hit) return null;
  const fullPath = hit.path || `${targetDir === '/' ? '' : targetDir}/${pickName(hit)}`;
  return { fsId: String(hit.fs_id), name: pickName(hit), path: fullPath };
}

// ---- list ----
async function listFiles(dirPath = '/') {
  const uploader = getUploader();
  if (!uploader) return;

  console.log(`--- ファイル一覧: ${dirPath} ---`);
  const res = await uploader.fetchFileList(dirPath);
  if (!res.success) return console.error('取得失敗:', res);

  const files = extractFiles(res);
  if (files.length === 0) return console.log('(ファイルなし)');

  console.log('fs_id'.padEnd(16) + '名前'.padEnd(40) + 'サイズ'.padEnd(15) + '更新日時');
  console.log('-'.repeat(90));
  for (const f of files) {
    const id = f.fs_id != null ? String(f.fs_id) : '-';
    const name = pickName(f);
    const size = f.size != null ? `${f.size} B` : '-';
    const mtime = f.server_mtime ? new Date(f.server_mtime * 1000).toLocaleString() : '-';
    console.log(id.padEnd(16) + String(name).padEnd(40) + String(size).padEnd(15) + mtime);
  }
}

// ---- download ----
async function download(fsId, savePath) {
  const uploader = getUploader();
  if (!uploader) return;

  console.log(`--- ダウンロード: fs_id=${fsId} ---`);
  const res = await uploader.downloadFile(fsId);
  if (!res.success) return console.error('ダウンロード失敗:', res);

  if (Buffer.isBuffer(res.data)) {
    fs.writeFileSync(savePath, res.data);
    return console.log(`保存完了: ${savePath} (${res.data.length} bytes)`);
  }
  if (res.data && typeof res.data.pipe === 'function') {
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(savePath);
      res.data.pipe(ws);
      ws.on('finish', resolve);
      ws.on('error', reject);
    });
    return console.log(`保存完了: ${savePath}`);
  }
  const url = res.downloadLink || res.downloadUrl;
  if (url) {
    const r = await fetch(url, {
      headers: {
        Cookie: `ndus=${credentials.ndus}`,
        'User-Agent': credentials.browserId || 'Mozilla/5.0',
        Referer: 'https://www.terabox.com/'
      },
      redirect: 'follow'
    });
    if (!r.ok || !r.body) return console.error(`HTTP ${r.status} ${r.statusText}`);
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(savePath));
    return console.log(`保存完了: ${savePath}`);
  }
  console.log('レスポンス構造:', res);
}

// ---- upload ----
async function uploadFile(localPath, remoteDir = '/', remoteName = null) {
  const uploader = getUploader();
  if (!uploader) return;

  if (!fs.existsSync(localPath)) return console.error(`ファイルが存在しません: ${localPath}`);
  const stat = fs.statSync(localPath);
  if (stat.isDirectory()) return console.error('ディレクトリはアップロードできません。ファイルを指定してください。');

  console.log(`--- アップロード: ${localPath} -> ${remoteDir} ---`);
  const res = await uploader.uploadFile(localPath, remoteName, remoteDir);
  if (!res.success) return console.error('アップロード失敗:', res);

  const d = res.fileDetails || {};
  console.log(`成功: fs_id=${d.fs_id} path=${d.path || remoteDir}`);
}

// ---- mkdir ----
async function mkdir(remoteDir) {
  const uploader = getUploader();
  if (!uploader) return;

  console.log(`--- ディレクトリ作成: ${remoteDir} ---`);
  const res = await uploader.createDirectory(remoteDir);
  console.log(res.success ? '成功' : '失敗', res);
}

// ---- move ----
async function move(fromPath, toDir, newName = null) {
  const uploader = getUploader();
  if (!uploader) return;

  console.log(`--- 移動: ${fromPath} -> ${toDir}/${newName || ''} ---`);
  const res = await uploader.moveFiles(fromPath, toDir, newName);
  console.log(res.errno === 0 ? '成功' : '失敗', res);
}

// ---- delete（moveFiles でゴミ箱移動できる場合の代替） ----
// ※ 既存クラスに delete メソッドがない場合は未実装。ある場合のみ動く。
async function remove(targetPath) {
  const uploader = getUploader();
  if (!uploader) return;

  if (typeof uploader.deleteFiles !== 'function') {
    return console.error('この TeraboxUploader には deleteFiles が実装されていません。');
  }
  console.log(`--- 削除: ${targetPath} ---`);
  const res = await uploader.deleteFiles([targetPath]);
  console.log(res.success || res.errno === 0 ? '成功' : '失敗', res);
}

// ---- shorturl ----
async function shortUrl(arg, fsIdArg = null) {
  const uploader = getUploader();
  if (!uploader) return;

  let remotePath = arg;
  let fsId = fsIdArg;

  if (!fsId) {
    const resolved = await resolveFsId(uploader, arg);
    if (!resolved) return console.error(`ファイルが見つかりません: ${arg}`);
    fsId = resolved.fsId;
  }

  console.log(`--- 短縮URL生成: path=${remotePath} fs_id=${fsId} ---`);
  const res = await uploader.generateShortUrl(remotePath, fsId);
  if (!res.success) return console.error('失敗:', res);
  console.log('短縮URL:', res.shortUrl || res.url || res);
}

// ---- search（一覧から名前部分一致） ----
async function search(keyword, dirPath = '/') {
  const uploader = getUploader();
  if (!uploader) return;

  console.log(`--- 検索: "${keyword}" in ${dirPath} ---`);
  const res = await uploader.fetchFileList(dirPath);
  if (!res.success) return console.error('取得失敗:', res);

  const hits = extractFiles(res).filter(f => pickName(f).includes(keyword));
  if (hits.length === 0) return console.log('(該当なし)');

  for (const f of hits) {
    console.log(`${f.fs_id}\t${pickName(f)}\t${f.size ?? '-'} B`);
  }
}

// ---- ヘルプ ----
function help() {
  console.log(`使い方:
  node test.js list [dir]
  node test.js download <fs_id|ファイル名> [savePath]
  node test.js upload <localPath> [remoteDir] [remoteName]
  node test.js mkdir <remoteDir>
  node test.js move <fromPath> <toDir> [newName]
  node test.js rm <remotePath>
  node test.js shorturl <remotePath|ファイル名> [fs_id]
  node test.js search <keyword> [dir]
  node test.js streaming-download <fs_id|ファイル名> [savePath]
  node test.js streaming-url <fs_id|ファイル名>
  node test.js help`);
}

// ---- エントリポイント ----
const mode = process.argv[2];
const args = process.argv.slice(3);

(async () => {
  switch (mode) {
    case 'list':
      await listFiles(args[0] || '/');
      break;

    case 'download': {
      const arg = args[0];
      if (!arg) return help();
      const uploader = getUploader();
      if (!uploader) return;

      let fsId = arg;
      let resolvedName = null;
      if (!/^\d+$/.test(arg)) {
        const resolved = await resolveFsId(uploader, arg);
        if (!resolved) return console.error(`ファイルが見つかりません: ${arg}`);
        fsId = resolved.fsId;
        resolvedName = resolved.name;
        console.log(`名前から解決: ${arg} -> fs_id=${fsId}`);
      }
      const savePath = args[1] || path.join(__dirname, resolvedName || `downloaded_${fsId}.bin`);
      await download(fsId, savePath);
      break;
    }

    case 'upload':
      if (!args[0]) return help();
      await uploadFile(args[0], args[1] || '/', args[2] || null);
      break;

    case 'mkdir':
      if (!args[0]) return help();
      await mkdir(args[0]);
      break;

    case 'move':
      if (!args[0] || !args[1]) return help();
      await move(args[0], args[1], args[2] || null);
      break;

    case 'rm':
      if (!args[0]) return help();
      await remove(args[0]);
      break;

    case 'shorturl':
      if (!args[0]) return help();
      await shortUrl(args[0], args[1] || null);
      break;

    case 'search':
      if (!args[0]) return help();
      await search(args[0], args[1] || '/');
      break;

    case 'streaming-url': {
      const arg = args[0];
      if (!arg) {
        console.log('使用法: node test.js streaming-url <fs_id|ファイル名|フルパス>');
        return;
      }
      const uploader = getUploader();
      if (!uploader) return;
      try {
        let resolvedPath = arg;
        if (/^\d+$/.test(arg) || !arg.startsWith('/')) {
          const resolved = await resolveFsId(uploader, arg);
          if (!resolved || !resolved.path) return console.error(`ファイルが見つかりません: ${arg}`);
          resolvedPath = resolved.path;
          console.log(`パスに解決: ${arg} -> path=${resolvedPath}`);
        }
        const url = uploader.getStreamingUrl({ path: resolvedPath });
        console.log('生成されたストリーミングURL:', url);
      } catch (e) {
        console.error('エラー:', e.message);
      }
      break;
    }

    case 'streaming-download': {
      const arg = args[0];
      if (!arg) {
        console.log('使用法: node test.js streaming-download <fs_id|ファイル名|フルパス> [savePath]');
        return;
      }
      const uploader = getUploader();
      if (!uploader) return;

      let resolvedPath = arg;
      let resolvedName = null;
      if (/^\d+$/.test(arg) || !arg.startsWith('/')) {
        const resolved = await resolveFsId(uploader, arg);
        if (!resolved || !resolved.path) return console.error(`ファイルが見つかりません: ${arg}`);
        resolvedPath = resolved.path;
        resolvedName = resolved.name;
        console.log(`パスに解決: ${arg} -> path=${resolvedPath}`);
      } else {
        resolvedName = arg.substring(arg.lastIndexOf('/') + 1);
      }

      const outDir = path.resolve(__dirname, "downloads");
      fs.mkdirSync(outDir, { recursive: true });
      const defaultName = resolvedName ? resolvedName.replace(/[^a-zA-Z0-9_\-\.]/g, '_') : `streaming_video.mp4`;
      const savePath = args[1] ? path.resolve(args[1]) : path.join(outDir, path.basename(defaultName));
      console.log(`--- ストリーミングダウンロード開始 (FFmpeg必須) ---`);
      try {
        await uploader.downloadStreamingFile({ path: resolvedPath }, savePath);
        console.log(`ストリーミングダウンロード完了: ${savePath}`);
      } catch (e) {
        console.error('ストリーミングダウンロード失敗:', e.message);
      }
      break;
    }

    default:
      help();
  }
})().catch(err => console.error('エラー:', err.message));