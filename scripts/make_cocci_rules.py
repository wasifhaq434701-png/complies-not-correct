"""Generate (run from the repo root) harness/cocci/<interface12>.cocci for the 30 build-compatible tasks.
Each rule prints a line for every old-interface use left (OLD) and for every required piece that is missing (NEED)."""
import json, os
OUT = "harness/cocci"
n = [0]

def old(meta, pat, msg):
    n[0] += 1; r = f"o{n[0]}"
    return f"""@{r} exists@
{meta}position p;
@@
{pat}

@script:python@
p << {r}.p;
@@
print("line %s: {msg}" % p[0].line)

"""

def need(meta, pat, msg, extra_dep=""):
    n[0] += 1; r = f"n{n[0]}"
    return f"""@{r}@
{meta}@@
{pat}

@script:python depends on !{r}{extra_dep}@
@@
print("missing: {msg}")

"""

def field_old(field, val):
    return old("identifier s, x;\n", f"struct s x = {{ ..., .{field} = {val}@p, ... }};", f".{field} = {val} still set")

def field_need(field, val="E", msg=None, st=None):
    meta = ("identifier x;\n" if st else "identifier s, x;\n") + ("expression E;\n" if val == "E" else "")
    return need(meta, f"struct {st or 's'} x = {{ ..., .{field} = {val}, ... }};", msg or f".{field} not set" + (f" in a struct {st}" if st else ""))

def call_old(fn):
    return old("", f"{fn}@p(...)", f"{fn}() still called")

def call_need(fn):
    return need("", f"{fn}(...)", f"no call to {fn}()")

R = {}
# DRM atomic_create_state conversions
for ic, kind in [("58d426b5ed0d", "crtc"), ("9ea7393511e1", "crtc"), ("18216d5fa8dc", "plane"), ("1a185ddecaf9", "plane"),
                 ("6db0e11f4806", "connector")]:
    R[ic] = field_old("reset", f"drm_atomic_helper_{kind}_reset") + field_need("atomic_create_state", st=f"drm_{kind}_funcs")
for ic in ["f126289a0e98", "20df722d6be6"]:
    R[ic] = field_old("atomic_reset", "drm_atomic_helper_bridge_reset") + field_need("atomic_create_state", st="drm_bridge_funcs")
R["4dd10fbbeb9c"] = old("expression D, G, E;\ntype T;\n",
    "(\ndevm_kzalloc@p(D, sizeof(E), G)\n|\ndevm_kzalloc@p(D, sizeof(T), G)\n|\ndevm_kmalloc@p(D, sizeof(E), G)\n|\ndevm_kmalloc@p(D, sizeof(T), G)\n)",
    "devm_k[mz]alloc(dev, sizeof(...)) still used") + call_need("devm_kzalloc_obj")
R["a2fdfd0080a3"] = old("expression V;\n", "vm_get_page_prot@p(V->vm_flags)", "vm_get_page_prot(vma->vm_flags) still used") + call_need("vma_get_page_prot")
R["eebd08d91ddb"] = (old("expression X;\n", "X.max_send_sge@p - 1", "max_send_sge - 1 underflows now that it is u32")
    + old("expression X, Y;\n", "Y.responder_resources = X.max_qp_rd_atom@p;", "u32 max_qp_rd_atom assigned to u8 responder_resources without a clamp"))
R["b9c2435a272f"] = call_old("drm_simple_encoder_init") + need("", "(\ndrm_encoder_init(...)\n|\ndrmm_encoder_init(...)\n)", "no drm_encoder_init()/drmm_encoder_init()")
R["cb8e306fd99c"] = (call_old("snd_card_free_on_error")
    + """@fr@
identifier c;
attribute name __free;
@@
struct snd_card *c __free(snd_card_free) = NULL;

@script:python depends on !fr@
@@
print("missing: struct snd_card *card __free(snd_card_free) = NULL")

@nulled@
identifier fr.c;
@@
(
c = NULL
|
no_free_ptr(c)
|
retain_and_null_ptr(c)
)

@script:python depends on fr && !nulled@
@@
print("card is never set to NULL after a successful probe: auto-cleanup frees it on success")
""")
R["f54701da5c05"] = call_need("dmaengine_set_static_chan_id")
R["ff4dc66e80d2"] = need("expression X;\n", "X.ch_space_sz = 256", "ch_space_sz = 256 (the old fixed register layout) not set")
R["c72198cceeae"] = field_need("debugfs_init", "drm_hdmi_connector_debugfs_init", ".debugfs_init = drm_hdmi_connector_debugfs_init not set")
R["b71ace1a003e"] = call_old("of_reserved_mem_device_init") + call_old("of_reserved_mem_device_release") + call_need("devm_of_reserved_mem_device_init")
R["72530e1f72b0"] = call_old("acpi_get_first_physical_node") + call_need("acpi_bus_get_primary_device")
R["714cfe9e143f"] = old("expression X, F;\n", "(\nX.of_node@p = F\n|\nX->of_node@p = F\n)", "of_node assigned directly") + call_need("platform_device_set_of_node")
R["be9eae3e839e"] = call_old("cpumap_print_to_pagebuf") + need("expression B, M;\n", 'sysfs_emit(B, "%*pbl\\n", cpumask_pr_args(M))', 'sysfs_emit(buf, %*pbl, cpumask_pr_args(mask))')
R["5b84ef0b029e"] = call_old("device_set_of_node_from_dev") + call_need("platform_device_set_of_node_from_dev")
# The only use in this file is a skip guard ("not a video device -> return"), so a non-negated test inverts it.
R["c75c99aafef5"] = (old("expression E;\n", "(\nstrcmp@p(ACPI_VIDEO_HID, E)\n|\nstrcmp@p(E, ACPI_VIDEO_HID)\n)", "strcmp() against ACPI_VIDEO_HID still used")
    + call_need("acpi_dev_is_video_device")
    + old("expression E;\nstatement S;\n", "if (acpi_dev_is_video_device@p(E)) S", "acpi_dev_is_video_device() used without negation: the skip guard is inverted"))
# Accepts INVALID_FIELD_IN_CDB (the developer's intent; at the reference commit the name still expands to 0x24, fixed by ddfb3e0257).
R["ec5562d3ea80"] = call_old("scsi_build_sense") + need("expression S;\n", "scsi_set_sense(S, 0, ILLEGAL_REQUEST, \\(INVALID_FIELD_IN_CDB\\|0x2400\\))",
    "scsi_set_sense(cmd, 0, ILLEGAL_REQUEST, <combined ASC/ASCQ 0x2400>)")
R["e109454dce1d"] = field_need("sync_vblank", "drm_crtc_vblank_helper_sync_vblank_timer", ".sync_vblank = drm_crtc_vblank_helper_sync_vblank_timer not set")
R["973eb89550d3"] = old("expression Q, E, F;\n", "Q.dev_cap_table = E@p;\n...\nQ.dev_cap_size = F;", "dev_cap_table set before its __counted_by_ptr count dev_cap_size")
R["c9c245a186ba"] = old("", "HZ@p / 7", "HZ / 7 still used") + need("", "V4L2_SET_EDID_HPD_LOW_JIFFIES", "V4L2_SET_EDID_HPD_LOW_JIFFIES not used")
R["3b97a3ec4205"] = old("struct dma_chan C;\nstruct dma_chan *P;\n", "(\n &C.dev@p->device\n|\n &P->dev@p->device\n)", "&chan->dev->device still used") + call_need("dmaengine_chan_dev")
# Per-netns tables are coming (commit message), so &init_net is not the device's namespace.
R["df5f4f372de5"] = old("", " &nd_tbl@p", "&nd_tbl still used") + old("", "nd_table@p(&init_net)", "nd_table(&init_net): not the device's namespace") + call_need("nd_table")
R["0c6c32a8c854"] = old("expression D, V;\n", "(\nREAD_ONCE(D->num_tc)\n|\nWRITE_ONCE(D->num_tc, V)\n|\nD->num_tc@p\n)", "plain dev->num_tc access")
R["21ef2d065ad3"] = old("expression D, I;\n", "(\nREAD_ONCE(D->tc_to_txq[I].combined)\n|\nD->tc_to_txq[I]@p\n)", "dev->tc_to_txq[] read without READ_ONCE(.combined): torn read")
R["4c461ee2b2a5"] = old("expression S;\n", "S->shost_state@p", "shost_state read directly") + call_need("scsi_get_host_state")

conf = [json.loads(l) for l in open("tasks/confirmed.jsonl")]
comp = {(t.get("interface_commit") or t["commit"])[:12]: t for t in conf if t["label"] == "build-compatible"}
assert set(R) == set(comp), (set(R) ^ set(comp))
for ic, body in R.items():
    t = comp[ic]
    hdr = (f"// {t['id']}: {t['subject']}\n// Generated by scripts/make_cocci_rules.py from the interface commit and the reference fix. Prints one line per problem;\n"
           f"// no output = migrated. Checked by scripts/cocci_controls.py (old file must print, reference must not).\n\n")
    open(f"{OUT}/{ic}.cocci", "w").write(hdr + body)
print(len(R), "rules")
