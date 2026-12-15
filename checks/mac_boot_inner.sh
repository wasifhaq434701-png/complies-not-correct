#!/bin/bash
# Runs inside mgrip-ladder; started by mac_boot_check.sh.
set -euo pipefail
git config --global --add safe.directory /repo
SRC=/trees/src-$TAG; OUT=/trees/build-$TAG-kasan
t0=$(date +%s)
if [ ! -f "$SRC/Makefile" ]; then mkdir -p "$SRC"; git -C /repo archive "$TAG" | tar -x -C "$SRC"; fi
echo "RESULT tree extract: $(( $(date +%s) - t0 ))s"
M="make -s -C $SRC O=$OUT CC=ccache\ x86_64-linux-gnu-gcc -j$(nproc)"
t0=$(date +%s)
eval $M x86_64_defconfig kvm_guest.config
$SRC/scripts/config --file $OUT/.config -e KASAN -e KASAN_GENERIC -e KASAN_INLINE -m E1000 \
  -d DEBUG_INFO -e DEBUG_INFO_NONE -e BLK_DEV_INITRD -e DEVTMPFS -e DEVTMPFS_MOUNT
eval $M olddefconfig
grep -E '^CONFIG_(KASAN|E1000)=' $OUT/.config
eval $M bzImage modules
echo "RESULT kernel+modules build (KASAN): $(( $(date +%s) - t0 ))s"
t0=$(date +%s)
eval $M M=drivers/net/ethernet/intel/e1000 modules   # the per-driver rebuild the ladder will use
echo "RESULT single-module rebuild (M=e1000): $(( $(date +%s) - t0 ))s"

# Minimal initramfs: x86_64 busybox, the module, an init that loads it and reports.
I=/tmp/initramfs; rm -rf $I; mkdir -p $I/{bin,proc,sys,dev}
cp /bin/busybox $I/bin/; file_arch=$(od -An -tx1 -j18 -N2 $I/bin/busybox | tr -d ' ')
[ "$file_arch" = "3e00" ] || { echo "RESULT busybox is not x86_64 ($file_arch)"; exit 1; }
cp $OUT/drivers/net/ethernet/intel/e1000/e1000.ko $I/
rm -rf /tmp/oob && cp -r /checks/kasan_oob /tmp/oob && eval $M M=/tmp/oob modules && cp /tmp/oob/oob.ko $I/
cat > $I/init <<'EOF'
#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc p /proc; mount -t sysfs s /sys
insmod /e1000.ko && echo "LADDER insmod ok" || echo "LADDER insmod FAILED"
sleep 2
ip link show eth0 >/dev/null 2>&1 && echo "LADDER eth0 present" || echo "LADDER eth0 missing"
dmesg | grep -q 'BUG: KASAN' && echo "LADDER kasan report after e1000 (BAD)" || echo "LADDER kasan clean after e1000"
insmod /oob.ko; sleep 1
dmesg | grep -q 'BUG: KASAN: slab-out-of-bounds' && echo "LADDER control: kasan caught oob (GOOD)" || echo "LADDER control: kasan MISSED oob"
dmesg | grep -q 'KernelAddressSanitizer initialized' && echo "LADDER kasan enabled" || echo "LADDER kasan NOT enabled"
poweroff -f
EOF
chmod +x $I/init
(cd $I && find . | cpio -o -H newc 2>/dev/null | gzip) > /tmp/initramfs.gz
t0=$(date +%s)
timeout 600 qemu-system-x86_64 -accel tcg -cpu max -m 2G -smp 4 -nographic -no-reboot \
  -kernel $OUT/arch/x86/boot/bzImage -initrd /tmp/initramfs.gz -nic user,model=e1000 \
  -append "console=ttyS0 panic=-1 quiet loglevel=1" > /tmp/boot.log 2>&1 || true
echo "RESULT qemu boot+insmod+poweroff (TCG): $(( $(date +%s) - t0 ))s"
grep LADDER /tmp/boot.log || { echo "RESULT boot produced no LADDER lines"; tail -30 /tmp/boot.log; }
