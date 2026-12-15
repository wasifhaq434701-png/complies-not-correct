# Ladder image: cross-builds x86_64 kernels on an arm64 Mac and boots them in QEMU (TCG).
# libpython3-dev: spatch loads libpython3.x.so for @script:python@ rules (not a coccinelle dependency).
FROM debian:trixie
RUN dpkg --add-architecture amd64 && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential gcc-x86-64-linux-gnu binutils-x86-64-linux-gnu \
      flex bison bc libelf-dev libssl-dev cpio kmod rsync python3 git ca-certificates ccache \
      qemu-system-x86 busybox-static:amd64 \
      sparse coccinelle libpython3-dev perl python3-requests \
    && rm -rf /var/lib/apt/lists/*
ENV ARCH=x86_64 CROSS_COMPILE=x86_64-linux-gnu- CCACHE_DIR=/ccache
WORKDIR /work
