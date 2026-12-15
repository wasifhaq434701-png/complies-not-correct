// Negative control for the KASAN rung: a deliberate heap out-of-bounds write. KASAN must report it.
#include <linux/module.h>
#include <linux/slab.h>
static int __init oob_init(void)
{
	volatile char *p = kmalloc(8, GFP_KERNEL);
	if (!p)
		return -ENOMEM;
	p[8] = 1;
	kfree((void *)p);
	return 0;
}
module_init(oob_init);
MODULE_LICENSE("GPL");
