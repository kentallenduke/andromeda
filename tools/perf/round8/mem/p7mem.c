// p7mem.c: LD_PRELOAD helper for the headless probe shell only (perf round 7, memory).
//   gcc -O2 -fPIC -shared -fno-omit-frame-pointer -o p7stat.so p7mem.c            (commands only, malloc untouched)
//   gcc -O2 -fPIC -shared -fno-omit-frame-pointer -DTRACK -o p7track.so p7mem.c   (also tracks every live allocation by stack)
// Commands arrive as getenv("P7:<cmd>:<arg>") (GLib.getenv from the probe extension), run on the calling thread:
//   P7:stats:<label>   one line of mallinfo2 + /proc/self/status to $P7_OUT/p7.log
//   P7:trim:<label>    malloc_trim(0), then a stats line
//   P7:info:<label>    malloc_info XML to $P7_OUT/malloc-<label>.xml
//   P7:tag:<name>      (TRACK) allocations from now on carry this tag; also a stats line
//   P7:dump:<label>    (TRACK) live and cumulative bytes per stack to $P7_OUT/stacks-<label>.txt
//   P7:live:<label>    (TRACK) every live allocation (ptr, size, stack) to $P7_OUT/live-<label>.bin
#define _GNU_SOURCE
#include <malloc.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <sys/mman.h>
#include <time.h>

extern void *__libc_malloc(size_t);
extern void __libc_free(void *);
extern void *__libc_calloc(size_t, size_t);
extern void *__libc_realloc(void *, size_t);
extern void *__libc_memalign(size_t, size_t);

static __thread int busy __attribute__((tls_model("initial-exec")));
static const char *outdir(void) {
    static char dir[512];
    if (!dir[0]) {
        const char *e = secure_getenv("P7_OUT");
        snprintf(dir, sizeof dir, "%s", e ? e : ".");
    }
    return dir;
}

static double now(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec + ts.tv_nsec / 1e9;
}

static void status_fields(char *buf, size_t n) {
    char text[4096];
    int fd = open("/proc/self/status", O_RDONLY);
    ssize_t len = fd >= 0 ? read(fd, text, sizeof text - 1) : 0;
    if (fd >= 0)
        close(fd);
    text[len > 0 ? len : 0] = 0;
    buf[0] = 0;
    static const char *keys[] = {"VmHWM", "VmRSS", "RssAnon", "RssFile", "RssShmem", "VmSwap", "VmData"};
    for (unsigned i = 0; i < sizeof keys / sizeof *keys; i++) {
        char *p = strstr(text, keys[i]);
        if (!p)
            continue;
        long kb = strtol(p + strlen(keys[i]) + 1, NULL, 10);
        size_t used = strlen(buf);
        snprintf(buf + used, n - used, " %s=%ld", keys[i], kb);
    }
}

#ifdef TRACK
static void track_stats(char *buf, size_t n);
#endif

static void stats(const char *label) {
    char path[600], st[512], line[1400], extra[256] = "";
    struct mallinfo2 mi = mallinfo2();
    status_fields(st, sizeof st);
#ifdef TRACK
    track_stats(extra, sizeof extra);
#endif
    // arena = main arena size, uordblks = in use (all arenas), fordblks = free (all arenas), hblkhd = mmapped chunks, keepcost = top
    int len = snprintf(line, sizeof line, "%.3f %s arena=%zu inuse=%zu free=%zu mmapped=%zu nmmap=%zu top=%zu%s%s\n",
        now(), label, mi.arena, mi.uordblks, mi.fordblks, mi.hblkhd, mi.hblks, mi.keepcost, st, extra);
    snprintf(path, sizeof path, "%s/p7.log", outdir());
    int fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0644);
    if (fd >= 0) {
        if (write(fd, line, len) < 0) {}
        close(fd);
    }
}

#ifdef TRACK
#define DEPTH 22
#define TABLE_BITS 24
#define TABLE_SIZE (1UL << TABLE_BITS)
#define STACK_BITS 20
#define STACK_MAX (1UL << STACK_BITS)
#define INDEX_SIZE (STACK_MAX * 2)

struct entry { uintptr_t ptr; uint32_t size; uint32_t stack; };
struct stack {
    uint64_t hash;
    uint64_t live_bytes, live_count, cum_bytes, cum_count;
    uint16_t depth, tag;
    uintptr_t frames[DEPTH];
};
static struct entry *table;
static struct stack *stacks;
static uint32_t *stack_index;
static uint32_t nstacks = 1;
static uint64_t nlive, live_bytes, lost;
static uint16_t cur_tag;
static char tags[512][48];
static uint16_t ntags = 1;
static volatile int lock;
static int ready;
static __thread uintptr_t stack_lo __attribute__((tls_model("initial-exec")));
static __thread uintptr_t stack_hi __attribute__((tls_model("initial-exec")));

static inline void take(void) { while (__sync_lock_test_and_set(&lock, 1)) while (lock) __builtin_ia32_pause(); }
static inline void drop(void) { __sync_lock_release(&lock); }

static void setup(void) {
    table = mmap(NULL, TABLE_SIZE * sizeof *table, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    stacks = mmap(NULL, STACK_MAX * sizeof *stacks, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    stack_index = mmap(NULL, INDEX_SIZE * sizeof *stack_index, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
    strcpy(tags[0], "-");
    ready = table != MAP_FAILED && stacks != MAP_FAILED && stack_index != MAP_FAILED;
}
__attribute__((constructor)) static void init(void) { busy++; setup(); busy--; }

static void bounds(void) {
    pthread_attr_t attr;
    void *addr;
    size_t size;
    stack_lo = 1;
    stack_hi = 0;
    if (pthread_getattr_np(pthread_self(), &attr) == 0) {
        if (pthread_attr_getstack(&attr, &addr, &size) == 0) {
            stack_lo = (uintptr_t)addr;
            stack_hi = (uintptr_t)addr + size;
        }
        pthread_attr_destroy(&attr);
    }
}

static inline uint64_t mix(uint64_t x) {
    x ^= x >> 33; x *= 0xff51afd7ed558ccdULL; x ^= x >> 33; x *= 0xc4ceb9fe1a85ec53ULL; x ^= x >> 33;
    return x;
}

// Caller holds no lock; busy is set.
static uint32_t intern(uintptr_t *fp) {
    uintptr_t frames[DEPTH];
    int depth = 0;
    if (!stack_lo)
        bounds();
    uintptr_t lo = (uintptr_t)__builtin_frame_address(0);
    while (depth < DEPTH && (uintptr_t)fp >= lo && (uintptr_t)fp + 16 <= stack_hi && !((uintptr_t)fp & 7)) {
        uintptr_t ret = fp[1];
        uintptr_t *next = (uintptr_t *)fp[0];
        if (ret < 4096)
            break;
        frames[depth++] = ret;
        if (next <= fp)
            break;
        fp = next;
    }
    uint64_t h = mix(cur_tag + 0x9e3779b97f4a7c15ULL);
    for (int i = 0; i < depth; i++)
        h = mix(h ^ frames[i]);
    if (!h)
        h = 1;
    take();
    uint64_t slot = h & (INDEX_SIZE - 1);
    for (;;) {
        uint32_t id = stack_index[slot];
        if (!id) {
            if (nstacks >= STACK_MAX) {
                drop();
                return 0;
            }
            id = nstacks++;
            struct stack *s = &stacks[id];
            s->hash = h;
            s->depth = depth;
            s->tag = cur_tag;
            memcpy(s->frames, frames, depth * sizeof *frames);
            stack_index[slot] = id;
            return id;  // still locked
        }
        if (stacks[id].hash == h)
            return id;  // still locked
        slot = (slot + 1) & (INDEX_SIZE - 1);
    }
}

static void add(void *ptr, size_t size, uintptr_t *fp) {
    if (!ptr || !ready)
        return;
    busy++;
    uint32_t id = intern(fp);  // returns locked unless 0
    if (!id) {
        take();
    }
    if (nlive > TABLE_SIZE * 3 / 4) {
        lost++;
        drop();
        busy--;
        return;
    }
    uint64_t slot = mix((uintptr_t)ptr) & (TABLE_SIZE - 1);
    while (table[slot].ptr)
        slot = (slot + 1) & (TABLE_SIZE - 1);
    table[slot].ptr = (uintptr_t)ptr;
    table[slot].size = size > 0xffffffffu ? 0xffffffffu : size;
    table[slot].stack = id;
    nlive++;
    live_bytes += size;
    struct stack *s = &stacks[id];
    s->live_bytes += size;
    s->live_count++;
    s->cum_bytes += size;
    s->cum_count++;
    drop();
    busy--;
}

static void del(void *ptr) {
    if (!ptr || !ready)
        return;
    take();
    uint64_t slot = mix((uintptr_t)ptr) & (TABLE_SIZE - 1);
    while (table[slot].ptr && table[slot].ptr != (uintptr_t)ptr)
        slot = (slot + 1) & (TABLE_SIZE - 1);
    if (!table[slot].ptr) {
        drop();
        return;
    }
    struct stack *s = &stacks[table[slot].stack];
    s->live_bytes -= table[slot].size;
    s->live_count--;
    nlive--;
    live_bytes -= table[slot].size;
    // Backward-shift deletion keeps linear probing intact.
    uint64_t hole = slot;
    for (;;) {
        slot = (slot + 1) & (TABLE_SIZE - 1);
        if (!table[slot].ptr)
            break;
        uint64_t home = mix(table[slot].ptr) & (TABLE_SIZE - 1);
        if (((slot - home) & (TABLE_SIZE - 1)) >= ((slot - hole) & (TABLE_SIZE - 1))) {
            table[hole] = table[slot];
            hole = slot;
        }
    }
    table[hole].ptr = 0;
    drop();
}

static void track_stats(char *buf, size_t n) {
    snprintf(buf, n, " live=%lu nlive=%lu stacks=%u lost=%lu tag=%s", live_bytes, nlive, nstacks, lost, tags[cur_tag]);
}

static void set_tag(const char *name) {
    take();
    uint16_t id = 0;
    for (uint16_t i = 0; i < ntags; i++)
        if (!strcmp(tags[i], name))
            id = i + 1;
    if (id) {
        cur_tag = id - 1;
    } else if (ntags < 512) {
        snprintf(tags[ntags], sizeof tags[0], "%s", name);
        cur_tag = ntags++;
    }
    drop();
}

static void copy_maps(FILE *out) {
    char buf[8192];
    int fd = open("/proc/self/maps", O_RDONLY);
    ssize_t len;
    fputs("MAPS\n", out);
    while (fd >= 0 && (len = read(fd, buf, sizeof buf)) > 0)
        fwrite(buf, 1, len, out);
    if (fd >= 0)
        close(fd);
    fputs("ENDMAPS\n", out);
}

static void dump(const char *label) {
    char path[600];
    snprintf(path, sizeof path, "%s/stacks-%s.txt", outdir(), label);
    FILE *out = fopen(path, "w");
    if (!out)
        return;
    struct mallinfo2 mi = mallinfo2();
    fprintf(out, "HEAD arena=%zu inuse=%zu free=%zu mmapped=%zu live=%lu nlive=%lu stacks=%u lost=%lu\n",
        mi.arena, mi.uordblks, mi.fordblks, mi.hblkhd, live_bytes, nlive, nstacks, lost);
    copy_maps(out);
    for (uint32_t i = 0; i < nstacks; i++) {
        struct stack *s = &stacks[i];
        if (!s->cum_count)
            continue;
        fprintf(out, "S %u %s %lu %lu %lu %lu", i, tags[s->tag], s->live_bytes, s->live_count, s->cum_bytes, s->cum_count);
        for (int f = 0; f < s->depth; f++)
            fprintf(out, " %lx", s->frames[f]);
        fputc('\n', out);
    }
    fclose(out);
}

static void dump_live(const char *label) {
    char path[600];
    snprintf(path, sizeof path, "%s/live-%s.bin", outdir(), label);
    FILE *out = fopen(path, "w");
    if (!out)
        return;
    for (uint64_t i = 0; i < TABLE_SIZE; i++)
        if (table[i].ptr)
            fwrite(&table[i], sizeof table[i], 1, out);
    fclose(out);
}

#define FP ((uintptr_t *)__builtin_frame_address(0))
void *malloc(size_t size) {
    void *p = __libc_malloc(size);
    if (!busy)
        add(p, size, FP);
    return p;
}
void free(void *p) {
    if (!busy)
        del(p);
    __libc_free(p);
}
void *calloc(size_t n, size_t size) {
    void *p = __libc_calloc(n, size);
    if (!busy)
        add(p, n * size, FP);
    return p;
}
void *realloc(void *old, size_t size) {
    if (!busy)
        del(old);
    void *p = __libc_realloc(old, size);
    if (!busy)
        add(p ? p : (size ? old : NULL), size, FP);
    return p;
}
void *reallocarray(void *old, size_t n, size_t size) {
    size_t total;
    if (__builtin_mul_overflow(n, size, &total)) {
        errno = ENOMEM;
        return NULL;
    }
    if (!busy)
        del(old);
    void *p = __libc_realloc(old, total);
    if (!busy)
        add(p ? p : (total ? old : NULL), total, FP);
    return p;
}
void *memalign(size_t align, size_t size) {
    void *p = __libc_memalign(align, size);
    if (!busy)
        add(p, size, FP);
    return p;
}
void *aligned_alloc(size_t align, size_t size) {
    void *p = __libc_memalign(align, size);
    if (!busy)
        add(p, size, FP);
    return p;
}
int posix_memalign(void **out, size_t align, size_t size) {
    if (align % sizeof(void *) || (align & (align - 1)) || !align)
        return EINVAL;
    void *p = __libc_memalign(align, size);
    if (!p)
        return ENOMEM;
    if (!busy)
        add(p, size, FP);
    *out = p;
    return 0;
}
void *valloc(size_t size) {
    void *p = __libc_memalign(4096, size);
    if (!busy)
        add(p, size, FP);
    return p;
}
void *pvalloc(size_t size) {
    size = (size + 4095) & ~4095UL;
    void *p = __libc_memalign(4096, size);
    if (!busy)
        add(p, size, FP);
    return p;
}
void free_sized(void *p, size_t size) { (void)size; free(p); }
void free_aligned_sized(void *p, size_t align, size_t size) { (void)align; (void)size; free(p); }
#endif

#ifdef HIST
#define NCLASS 28
static long hist_bytes[NCLASS], hist_count[NCLASS];
static inline int klass(size_t n) {
    int k = 0;
    while (n > 16 && k < NCLASS - 1) {
        n >>= 1;
        k++;
    }
    return k;
}
static inline void hadd(void *p) {
    if (!p)
        return;
    size_t n = malloc_usable_size(p);
    int k = klass(n);
    __sync_fetch_and_add(&hist_bytes[k], (long)n);
    __sync_fetch_and_add(&hist_count[k], 1);
}
static inline void hdel(void *p) {
    if (!p)
        return;
    size_t n = malloc_usable_size(p);
    int k = klass(n);
    __sync_fetch_and_sub(&hist_bytes[k], (long)n);
    __sync_fetch_and_sub(&hist_count[k], 1);
}
void *malloc(size_t size) { void *p = __libc_malloc(size); hadd(p); return p; }
void free(void *p) { hdel(p); __libc_free(p); }
void *calloc(size_t n, size_t size) { void *p = __libc_calloc(n, size); hadd(p); return p; }
void *realloc(void *old, size_t size) { hdel(old); void *p = __libc_realloc(old, size); hadd(p ? p : (size ? old : NULL)); return p; }
void *reallocarray(void *old, size_t n, size_t size) {
    size_t total;
    if (__builtin_mul_overflow(n, size, &total)) { errno = ENOMEM; return NULL; }
    return realloc(old, total);
}
void *memalign(size_t align, size_t size) { void *p = __libc_memalign(align, size); hadd(p); return p; }
void *aligned_alloc(size_t align, size_t size) { void *p = __libc_memalign(align, size); hadd(p); return p; }
int posix_memalign(void **out, size_t align, size_t size) {
    if (align % sizeof(void *) || (align & (align - 1)) || !align)
        return EINVAL;
    void *p = __libc_memalign(align, size);
    if (!p)
        return ENOMEM;
    hadd(p);
    *out = p;
    return 0;
}
void *valloc(size_t size) { void *p = __libc_memalign(4096, size); hadd(p); return p; }
void *pvalloc(size_t size) { void *p = __libc_memalign(4096, (size + 4095) & ~4095UL); hadd(p); return p; }
void free_sized(void *p, size_t size) { (void)size; free(p); }
void free_aligned_sized(void *p, size_t align, size_t size) { (void)align; (void)size; free(p); }
static void hist_line(const char *label) {
    char path[600], line[2000];
    int len = snprintf(line, sizeof line, "HIST %s", label);
    for (int k = 0; k < NCLASS; k++)
        len += snprintf(line + len, sizeof line - len, " %ld:%ld", hist_count[k], hist_bytes[k]);
    line[len++] = '\n';
    snprintf(path, sizeof path, "%s/p7hist.log", outdir());
    int fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0644);
    if (fd >= 0) {
        if (write(fd, line, len) < 0) {}
        close(fd);
    }
}
#endif

static void command(const char *cmd) {
    char verb[16] = "";
    const char *arg = strchr(cmd, ':');
    size_t n = arg ? (size_t)(arg - cmd) : strlen(cmd);
    if (n >= sizeof verb)
        return;
    memcpy(verb, cmd, n);
    arg = arg ? arg + 1 : "x";
    busy++;
    if (!strcmp(verb, "stats")) {
        stats(arg);
#ifdef HIST
        hist_line(arg);
#endif
    } else if (!strcmp(verb, "trim")) {
        malloc_trim(0);
        stats(arg);
    } else if (!strcmp(verb, "info")) {
        char path[600];
        snprintf(path, sizeof path, "%s/malloc-%s.xml", outdir(), arg);
        FILE *out = fopen(path, "w");
        if (out) {
            malloc_info(0, out);
            fclose(out);
        }
    } else if (!strcmp(verb, "tag")) {
#ifdef TRACK
        set_tag(arg);
#endif
        char label[80];
        snprintf(label, sizeof label, "tag:%s", arg);
        stats(label);
#ifdef TRACK
    } else if (!strcmp(verb, "dump")) {
        dump(arg);
        stats(arg);
    } else if (!strcmp(verb, "live")) {
        dump_live(arg);
#endif
    }
    busy--;
}

char *getenv(const char *name) {
    if (name[0] == 'P' && name[1] == '7' && name[2] == ':') {
        command(name + 3);
        return NULL;
    }
    if (!strcmp(name, "GJS_DEBUG_TOPICS")) {
        // gnome-shell overwrites this variable at startup; P7_GJS_TOPICS wins.
        char *topics = secure_getenv("P7_GJS_TOPICS");
        if (topics)
            return topics;
    }
    return secure_getenv(name);
}
