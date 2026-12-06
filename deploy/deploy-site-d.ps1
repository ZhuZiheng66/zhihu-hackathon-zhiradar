# 网站 D（zhihu-hackathon-ritui / 知界雷达）一键加密打包部署至腾讯云首尔服务器（一机多站架构）
# 严禁打印任何密钥或口令；.env.local 通过 SSH/SCP 加密通道点对点传输；绝不触碰网站 A/B/C 或旧 ritui。
param(
    [string]$ServerIp = "43.155.206.67",
    [string]$SshUser = "ubuntu",
    [string]$KeyPath = "$env:USERPROFILE\.ssh\zzh_seoul_ed25519",
    [string]$Domain = "radar.ziheng.site"
)

$ErrorActionPreference = "Stop"
$SiteDir = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$TmpDir = Join-Path $env:TEMP ("deploy-site-d-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force -Path $TmpDir | Out-Null

$sshOpts = @("-i", $KeyPath, "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=accept-new", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3")
$scpOpts = @("-O") + $sshOpts

try {
    Write-Host ">>> [1/4] 打包知界雷达（ZhiRadar）核心代码..." -ForegroundColor Cyan
    $siteTar = Join-Path $TmpDir "site-d.tar.gz"

    Push-Location $SiteDir
    $siteItems = @("server.js", "package.json", "public", "src") | Where-Object { Test-Path $_ }
    tar -czf $siteTar @siteItems
    Pop-Location

    Write-Host ">>> [2/4] 通过 SSH/SCP 加密上传代码包与环境配置..." -ForegroundColor Cyan
    $remoteTarget = "$SshUser@$ServerIp"
    & ssh @sshOpts $remoteTarget "mkdir -p /tmp/deploy-site-d"
    if ($LASTEXITCODE -ne 0) { throw "SSH 连接失败，请确认密钥已绑定且服务器可连通" }

    & scp @scpOpts $siteTar "${remoteTarget}:/tmp/deploy-site-d/"
    if ($LASTEXITCODE -ne 0) { throw "代码包上传失败" }

    $envLocal = Join-Path $SiteDir ".env.local"
    if (Test-Path $envLocal) {
        & scp @scpOpts $envLocal "${remoteTarget}:/tmp/deploy-site-d/.env.local"
        if ($LASTEXITCODE -ne 0) { throw ".env.local 加密上传失败" }
    } else {
        Write-Host ">>> 未发现本地 .env.local，将在云端仅写入基础公网环境变量" -ForegroundColor Yellow
    }

    Write-Host ">>> [3/4] 配置首尔服务器独立目录、systemd 守护与 Caddy 反代..." -ForegroundColor Cyan
    $caddyBlock = @"
$Domain {
    encode gzip zstd
    reverse_proxy 127.0.0.1:3088
}
"@
    $caddyFileLocal = Join-Path $TmpDir "05-zhihu-radar.caddy"
    [System.IO.File]::WriteAllText($caddyFileLocal, ($caddyBlock -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))
    & scp @scpOpts $caddyFileLocal "${remoteTarget}:/tmp/deploy-site-d/05-zhihu-radar.caddy"

    $remoteSetup = @'
set -euo pipefail
sudo mkdir -p /opt/sites/zhihu-hackathon-ritui /etc/caddy/sites.d
sudo tar -xzf /tmp/deploy-site-d/site-d.tar.gz -C /opt/sites/zhihu-hackathon-ritui

if [ -f /tmp/deploy-site-d/.env.local ]; then
    sudo cp /tmp/deploy-site-d/.env.local /opt/sites/zhihu-hackathon-ritui/.env.local
    sudo sed -i 's/\r$//' /opt/sites/zhihu-hackathon-ritui/.env.local
else
    sudo touch /opt/sites/zhihu-hackathon-ritui/.env.local
fi

sudo python3 - <<'PY'
from pathlib import Path
import re
p = Path('/opt/sites/zhihu-hackathon-ritui/.env.local')
txt = p.read_text(encoding='utf-8') if p.exists() else ''
overrides = {
    'HOST': '127.0.0.1',
    'PORT': '3088',
    'PUBLIC_MODE': 'true',
}
for k, v in overrides.items():
    if re.search(rf'^{k}=.*$', txt, flags=re.M):
        txt = re.sub(rf'^{k}=.*$', f'{k}={v}', txt, flags=re.M)
    else:
        txt = txt.rstrip() + f'\n{k}={v}\n'
p.write_text(txt.lstrip('\n'), encoding='utf-8')
PY
sudo chmod 600 /opt/sites/zhihu-hackathon-ritui/.env.local
sudo chown -R ubuntu:ubuntu /opt/sites/zhihu-hackathon-ritui

sudo tee /etc/systemd/system/site-zhihu-radar.service >/dev/null <<'UNIT'
[Unit]
Description=Site D - ZhiRadar (Port 3088)
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/sites/zhihu-hackathon-ritui
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /opt/sites/zhihu-hackathon-ritui/server.js
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT

sudo cp /tmp/deploy-site-d/05-zhihu-radar.caddy /etc/caddy/sites.d/05-zhihu-radar.caddy
sudo systemctl daemon-reload
sudo systemctl enable site-zhihu-radar
sudo systemctl restart site-zhihu-radar
sudo systemctl reload caddy || sudo systemctl restart caddy
rm -rf /tmp/deploy-site-d

sleep 2
echo ">>> SERVICE_STATUS: $(systemctl is-active site-zhihu-radar)"
echo ">>> CADDY_STATUS:   $(systemctl is-active caddy)"
curl -fsS http://127.0.0.1:3088/api/status && echo ""
'@
    $remoteShLocal = Join-Path $TmpDir "remote-deploy.sh"
    [System.IO.File]::WriteAllText($remoteShLocal, ($remoteSetup -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))
    & scp @scpOpts $remoteShLocal "${remoteTarget}:/tmp/deploy-site-d/remote-deploy.sh"
    & ssh @sshOpts $remoteTarget "bash /tmp/deploy-site-d/remote-deploy.sh"
    if ($LASTEXITCODE -ne 0) { throw "云端服务启动失败" }

    Write-Host ">>> [4/4] 知界雷达（ZhiRadar）云端服务部署完成！" -ForegroundColor Green
}
finally {
    if (Test-Path $TmpDir) {
        Remove-Item -Recurse -Force $TmpDir -ErrorAction SilentlyContinue
    }
}
