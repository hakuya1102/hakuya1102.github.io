---
title: "WSL2 + RTX 4060 Ti 搭建 LLM 推理引擎开发环境与目录架构"
date: 2026-12-21T00:40:00+08:00
draft: false
summary: "在 Windows 10 + E 盘独立 WSL2 (Ubuntu 24.04) + RTX 4060 Ti 16GB 上，搭建 SGLang 1.0 与 nano-vllm 双推理引擎可调试环境的完整目录规划、核心踩坑与跨设备远程开发架构。"
tags: ["SGLang", "nano-vllm", "WSL2", "CUDA", "LLM推理"]
categories: ["学习记录"]
math: false
typora-copy-images-to: images
---

为了系统学习现代 LLM 推理引擎底层（以 `SGLang` 为主线，配合 1,450 行的 `nano-vllm` 建立心智地图），我在本地 Windows 10 台式机（RTX 4060 Ti 16GB）上搭建了一套**零污染 C 盘、原生 Linux I/O 性能、依赖彻底隔离、支持本机与异地笔记本无缝断点调试**的开发环境。这篇笔记记录最终落地的架构、目录规划和实际踩过的几个典型坑。

---

## 一、总体架构与设计原则

整套环境围绕四条硬原则设计：

1. **计算留在 WSL2 原生 `ext4`，写作与文档留在 Windows**：
   - WSL2 本质是轻量级 Linux 虚拟机，原生目录（`~/`）跑在虚拟磁盘的 `ext4` 上；而 `/mnt/e/` 是通过 9P 桥接协议跨系统访问 Windows 的 NTFS。
   - 代码仓库、`.venv`、Git 元数据、Python 导入与 CUDA/JIT 编译涉及海量小文件读写，放 `/mnt/e/` 会慢 5–10 倍且容易踩权限/换行符坑；因此所有 Linux 代码、虚拟环境和模型缓存统一放 WSL2 原生目录。
   - Markdown 笔记与 Hugo 博客留在 Windows 盘，通过 GitHub 公私双仓同步，写文档不依赖家里主机开机。
2. **零 C 盘占用**：将全新的 `Ubuntu-24.04` 虚拟磁盘直接安装到 `E:\WSL\Ubuntu-24.04\ext4.vhdx`。
3. **工具全局、依赖项目隔离**：`uv`、`git`、编译链放 WSL2 全局；每个项目用 `uv venv --python 3.12 --managed-python` 建独立 `.venv`，避免 `torch` / CUDA 版本互相打架。
4. **严格手动启停**：远程通道与 WSL2 不做开机自启，不用或需要完整释放显卡资源时，直接 `wsl --shutdown` 即可瞬间归还内存与显存。

```text
┌──────────────────────────────────────────────────────────────────────┐
│  异地笔记本（远程开发终端）                                             │
│  ├── VS Code Remote-SSH ──► 家中 WSL2（原生 IPv6 直连 / Tailscale 备） │
│  └── 本地 Git 同步 ───────► GitHub 公开博客仓 & 私有笔记仓              │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
                                   ▼
┌──────────────────────────────────────────────────────────────────────┐
│  本地 Windows 10 主机（RTX 4060 Ti 16GB）                             │
│  ├── Windows 宿主机（E:\ 工作区 + 端口转发 + 博客/笔记 Git）            │
│  │    ├── E:\WSL\Ubuntu-24.04\ext4.vhdx   (WSL2 虚拟盘实体)           │
│  │    ├── E:\hakuya1102.github.io\        (公开 Hugo 博客仓)          │
│  │    ├── E:\notes\                       (私有笔记与路线图仓)         │
│  │    └── E:\llm\                         (只读电子书字典)            │
│  │                                                                   │
│  └── WSL2 Ubuntu-24.04（原生 ext4 文件系统）                           │
│       ├── ~/work/sglang/                  (SGLang 1.0 + 独立 .venv)   │
│       ├── ~/work/nano-vllm/               (nano-vllm  + 独立 .venv)   │
│       ├── ~/.cache/{uv,huggingface,flashinfer} (统一缓存)             │
│       └── ~/huggingface/Qwen3-0.6B        (软链复用 HF 缓存权重)      │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 二、目录结构规划

### 1. Windows 宿主机（`E:\`）

```text
E:\
├── WSL\
│   ├── Ubuntu-24.04\ext4.vhdx      # 全新 Ubuntu 24.04 虚拟磁盘（0 占 C 盘）
│   └── start-remote-ssh.{cmd,ps1}  # 手动远程保活与转发脚本（不入 Git）
├── hakuya1102.github.io\           # GitHub Public：Hugo + Blowfish 博客
│   └── content\
│       ├── learning\sglang\        # 推理引擎主线文章
│       ├── learning\llm\           # LLM 基础笔记
│       ├── travel\                 # 游记
│       └── posts\                  # 随笔
├── notes\                          # GitHub Private：私人笔记、路线图与复盘
└── llm\                            # 本地只读参考资料（按需查字典）
```

### 2. WSL2 `Ubuntu-24.04` 原生目录（`~/`）

```text
/home/<user>/
├── work/
│   ├── sglang/                     # SGLang 1.0 可编辑源码仓
│   │   ├── .venv/                  # 独立虚拟环境 (torch+cu134 / FlashInfer / sglang-kernel)
│   │   └── .vscode/                # launch.json & settings.json（git-ignored）
│   └── nano-vllm/                  # 1,450 行极简推理引擎（Module 1 地图）
│       ├── .venv/                  # 独立虚拟环境 (torch 2.8+cu128 / 预编译 flash-attn)
│       └── .vscode/                # 一键 F5 调试 example.py / bench.py
├── .cache/
│   ├── uv/                         # uv 包缓存（导出 UV_CACHE_DIR）
│   ├── huggingface/                # Hugging Face 模型权重缓存（导出 HF_HOME）
│   └── flashinfer/                 # FlashInfer JIT 编译产物缓存
└── huggingface/
    └── Qwen3-0.6B -> ~/.cache/huggingface/hub/models--Qwen--Qwen3-0.6B/snapshots/<hash>
```

---

## 三、部署实录一：`SGLang 1.0` 源码调试环境

### 1. 创建零 C 盘 WSL2 与基础环境

在 Windows PowerShell 中直接指定虚拟盘路径安装 `Ubuntu-24.04`：

```powershell
wsl --install Ubuntu-24.04 --location E:\WSL\Ubuntu-24.04 --no-launch
```

进入 WSL2 后确认 `nvidia-smi` 能正常识别 RTX 4060 Ti 16GB，全局安装 `uv`、`git`、`g++`、`cmake`、`ninja`、`ccache`、`gdb`、`tmux` 与最小化 Rust 工具链，再在 `~/work/sglang` 中创建独立 `.venv` 并以可编辑模式安装：

```bash
cd ~/work
git clone https://github.com/sgl-project/sglang.git
cd ~/work/sglang

uv venv --python 3.12 --managed-python
source .venv/bin/activate
uv pip install --prerelease=allow -e "python" pytest pre-commit
```

当前锁定环境版本：`sglang 1.0.1.dev`、`torch 2.15.0+cu134`、`sglang-kernel 0.4.12`、`flashinfer-python 0.7.6.post1`。

### 2. 实测踩到的 4 个关键坑

#### 坑 1：SGLang 1.0 移除了 `--disable-cuda-graph`
调试阶段跳过 CUDA Graph 捕获以加速启动，SGLang 1.0 已拆分为两个显式开关，同时在 16GB 显存上建议用 `--mem-fraction-static 0.65` 留足余量：

```bash
sglang serve Qwen/Qwen3-0.6B \
  --host 127.0.0.1 --port 30000 \
  --mem-fraction-static 0.65 \
  --disable-decode-cuda-graph \
  --disable-prefill-cuda-graph
```

#### 坑 2：FlashInfer JIT 找不到 `nvcc` 与 `-lcudart` / `-lcuda`
因为采用 pip 模块化 CUDA（没有装 4GB 系统级 `/usr/local/cuda`），虽然 `.venv/lib/python3.12/site-packages/nvidia/cu13/` 里已经带了 `nvcc` 和头文件，但默认找不到 `CUDA_HOME`，且 `nvidia/cu13` 目录名为 `lib`（而非 `lib64`）、缺少无版本号软链 `libcudart.so` 和 `stubs/libcuda.so`。

轻量解法——补 3 条软链并导出 `CUDA_HOME`（持久化到 `.venv/bin/activate` 与 `.vscode/settings.json`）：

```bash
CU13_DIR="$HOME/work/sglang/.venv/lib/python3.12/site-packages/nvidia/cu13"
ln -sfn "$CU13_DIR/lib" "$CU13_DIR/lib64"
ln -sfn libcudart.so.13 "$CU13_DIR/lib/libcudart.so"
mkdir -p "$CU13_DIR/lib/stubs"
ln -sfn /usr/lib/wsl/lib/libcuda.so.1 "$CU13_DIR/lib/stubs/libcuda.so"
```

#### 坑 3：真实请求开启采样（`temperature > 0`）才爆缺 `curand_kernel.h`
FlashInfer 是按需 JIT 编译的。早期简单冒烟未触发采样内核；当真正发 `/v1/chat/completions` 开启默认采样时，FlashInfer 首次编译 `sampling.cuh` 会 `#include <curand_kernel.h>`。由于 `torch+cu134` 依赖清单里默认不含 `curand`，直接补装模块化包即可：

```bash
uv pip install --no-deps nvidia-curand==10.4.4.49
```

#### 坑 4：VS Code 调试 `Scheduler` 子进程的断点位置
SGLang 的 `Scheduler` 运行在独立子进程中，`.vscode/launch.json` 必须开启：

```json
"justMyCode": false,
"subProcess": true
```

此外注意两点：
- **不要把断点打在 `def handle_generate_request(` 函数定义行**：Python 在启动早期 `import` 类定义时就会停住，此时模型未加载、30000 端口尚未监听，`curl` 会直接连不上；应打在函数体内部（如 `self._handle_generate_request(...)` 调用行）。
- 启动阶段会先经过内部健康检查（`HEALTH_CHECK_`），等终端打印 `The server is fired up and ready to roll!` 后再开启断点或按 `F5` 放行。

### 3. 验收结果
- 官方单测：`pytest -v test/registered/unit/layers/test_radix_linear_attention.py` → `4 passed`（注：`test/manual/` 多为多卡手工脚本，单卡日常回归优先跑 `test/registered/unit/`）。
- 流式推理：`Qwen/Qwen3-0.6B` 实测 `TTFT: 0.320s | Total: 0.898s`，FlashInfer 采样 JIT 与 Rust `sglang-radix-tree` 扩展均已编译缓存。
- `F5` 子进程断点成功命中 `scheduler.py` 请求入口并完成流式返回。

---

## 四、部署实录二：`nano-vllm` 极简引擎与权重零拷贝复用

直接扎进十几万行 `SGLang` 容易迷失，因此先在平级目录 `~/work/nano-vllm` 搭好 1,450 行（含 Chunked Prefill）的极简推理引擎作为解剖图谱。

### 1. 避开 `flash-attn` 源码编译大坑
`nano-vllm` 依赖 `flash-attn`，若在没有系统 `nvcc` 的 WSL2 里直接 `uv pip install -e .`，会触发漫长且极易失败的本地编译。得益于独立 `.venv` 隔离，直接为 `nano-vllm` 选用有官方预编译 wheel 的 **`torch==2.8.0+cu128`** + **`flash-attn==2.8.3.post2`（匹配 `cp312`、`cxx11abiTRUE`）**，再用 `--no-deps -e .` 安装，全程免编译且完全不影响 `sglang/.venv`：

```bash
cd ~/work
git clone https://github.com/GeeeekExplorer/nano-vllm.git
cd ~/work/nano-vllm

uv venv --python 3.12 --managed-python
source .venv/bin/activate

# 安装 PyTorch 2.8 (CUDA 12.8) 与官方预编译 flash-attn
uv pip install "torch==2.8.0+cu128" \
  --index-url https://mirrors.nju.edu.cn/pytorch/whl/cu128/ \
  --extra-index-url https://mirrors.aliyun.com/pypi/simple/ \
  --index-strategy unsafe-best-match

uv pip install --no-deps \
  "https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3.post2/flash_attn-2.8.3.post2%2Bcu12torch2.8cxx11abiTRUE-cp312-cp312-linux_x86_64.whl"

uv pip install "transformers>=4.51.0" xxhash einops
uv pip install --no-deps -e .
```

### 2. 软链复用本机已缓存的 `Qwen3-0.6B`
`example.py` 默认读取 `~/huggingface/Qwen3-0.6B/`。直接建软链指向前面 `SGLang` 已缓存的 Hugging Face 快照目录，不重复下载 1.5 GB 权重：

```bash
mkdir -p ~/huggingface
ln -sfn ~/.cache/huggingface/hub/models--Qwen--Qwen3-0.6B/snapshots/<snapshot_hash> ~/huggingface/Qwen3-0.6B

python example.py
```

实测两条示例 prompt 均在 RTX 4060 Ti 上流畅输出完整生成结果，并已配置 `.vscode/launch.json` 支持直接 `F5` 单步跟踪 `LLMEngine` → `Scheduler` → `BlockManager` → `ModelRunner` → `Attention`。

---

## 五、本机与异地开发接入方式

### 1. 本机开发（Windows + VS Code Remote-WSL）
安装官方 `Remote - WSL` 插件后，在 WSL2 目标目录中直接执行一行命令即可拉起零延迟直连的 VS Code 窗口：

```bash
cd ~/work/nano-vllm && code .
```

### 2. 异地笔记本远程开发（Remote-SSH）
由于 Windows 10 不支持 WSL2 的 `networkingMode=mirrored` 模式，远程连回家中 WSL2 采用“**原生公网 IPv6 直连为主、Tailscale 为纯 IPv4 备用**”的双通道方案：

1. **路由器侧**：开启 IPv6 `Passthrough`，让 Windows 宿主机直接获取运营商公网 IPv6 地址；
2. **宿主机侧**：Windows 防火墙仅放行单个高位 TCP 端口，使用系统自带 `netsh interface portproxy add v6tov4` 将 `[::]:<PORT>` 转发至 WSL2 内部 `sshd` 的 `22` 端口（WSL2 内锁定密码、仅允许 `ed25519` 公钥登录）；
3. **动态前缀应对**：出门前手动启动一次守护脚本，保活 `Ubuntu-24.04`、自动校对 WSL2 重启后的内网 IP，并定时将变化的公网 IPv6 同步到免费 DDNS 的 `AAAA` 记录；
4. **客户端侧**：笔记本在 `~/.ssh/config` 中配置域名别名（强制 `AddressFamily inet6`），直接通过 VS Code `Remote - SSH` 打开 `/home/<user>/work/...`。

---

## 六、常用日常维护命令速查

```powershell
# 进入开发发行版
wsl -d Ubuntu-24.04

# 彻底关闭 WSL2（释放 100% 宿主机内存与 GPU 显存）
wsl --shutdown

# 冷备份整个开发系统盘到镜像文件
wsl --export Ubuntu-24.04 E:\WSL\backup-ubuntu-24.04.tar
```
