/* WCC 的 vfscanf，MIT 许可见 wcc.json。补齐字符读取和输入结束处理。 */
#include "stdio.h"
#include "ctype.h"
#include "stdarg.h"
#include "stdbool.h"
#include "stdint.h"  // SIZE_MAX
#include "string.h"

#ifndef __NO_FLONUM
#include "math.h"
#endif

typedef struct {
  va_list ap;
} VaList;

static int digit_value(int c) {
  if ('0' <= c && c <= '9') return c - '0';
  if ('a' <= c && c <= 'f') return c - 'a' + 10;
  if ('A' <= c && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int take_char(FILE *fp, int *left) {
  if (*left <= 0) return EOF;
  --*left;
  return fgetc(fp);
}

/* 整数字段的宽度包括符号和进制前缀，下一字段的首字符要放回去。 */
static bool read_llong(FILE *fp, int base, int width, long long *out) {
  int left = width > 0 ? width : 0x7fffffff;
  int c = take_char(fp, &left);
  bool negative = c == '-';
  if (negative || c == '+') c = take_char(fp, &left);
  unsigned long long value = 0;
  bool matched = false;
  if (c == '0' && (base == 0 || base == 16)) {
    matched = true;
    c = take_char(fp, &left);
    if (c == 'x' || c == 'X') {
      base = 16;
      matched = false;
      c = take_char(fp, &left);
    } else if (base == 0) base = 8;
  } else if (base == 0) base = 10;
  int digit;
  while ((digit = digit_value(c)) >= 0 && digit < base) {
    matched = true;
    value = value * base + digit;
    c = take_char(fp, &left);
  }
  if (c != EOF) ungetc(c, fp);
  *out = negative ? -value : value;
  return matched;
}

static bool read_store_llong(FILE *fp, int base, int width, int length, bool skip, VaList *va) {
  long long value;
  bool matched = read_llong(fp, base, width, &value);
  if (!matched || skip) return matched;
  switch (length) {
  case -2: *va_arg(va->ap, char*) = value; break;
  case -1: *va_arg(va->ap, short*) = value; break;
  case 0:  *va_arg(va->ap, int*) = value; break;
  case 1:  *va_arg(va->ap, long*) = value; break;
  default: *va_arg(va->ap, long long*) = value; break;
  }
  return true;
}

#ifndef __NO_FLONUM
static long double ipow(long double base, long x) {
  long double result = 1;
  long double a = base;
  for (; x > 0; x >>= 1, a *= a) {
    if ((x & 1) != 0)
      result *= a;
  }
  return result;
}

static bool read_ldouble(FILE *fp, long double *p) {
  int c = fgetc(fp);
  bool negative = false;
  switch (c) {
  case '-':
    negative = true;
    // 继续处理符号。
  case '+':
    c = fgetc(fp);
    break;
  default:
    break;
  }

  bool result = false;
  long double ld;
  switch (toupper(c)) {
  case 'I':
    if (toupper(c = fgetc(fp)) == 'N' && toupper(c = fgetc(fp)) == 'F') {
      ld = INFINITY;
      result = true;
      c = EOF;
    }
    break;
  case 'N':
    if (toupper(c = fgetc(fp)) == 'A' && toupper(c = fgetc(fp)) == 'N') {
      ld = NAN;
      result = true;
      c = EOF;
    }
    break;

  default:
    {
      long long x = 0, y = 0;
      int suborder = 0;
      if (isdigit(c)) {
        do {
          x = x * 10 + (c - '0');
          c = fgetc(fp);
        } while (isdigit(c));
        result = true;
      }
      if (c == '.') {
        for (;;) {
          c = fgetc(fp);
          if (!isdigit(c))
            break;
          y = y * 10 + (c - '0');
          ++suborder;
        }
        result = true;
      }
      if (result) {
        long long order = 0;
        if (toupper(c) == 'E') {
          if (!read_llong(fp, 10, 0, &order))
            break;
          c = fgetc(fp);
        }

        ld = x;
        if (suborder > 0)
          ld += (long double)y / ipow(10, suborder);
        if (order > 0)
          ld *= ipow(10, order);
        else if (order < 0)
          ld /= ipow(10, -order);
      }
    }
    break;
  }

  if (result)
    *p = negative ? -ld : ld;
  if (c != EOF)
    ungetc(c, fp);
  return result;
}

static bool read_store_float(FILE *fp, int long_count, bool skip, VaList *va) {
  long double x;
  if (!read_ldouble(fp, &x))
    return false;

  if (skip) return true;
  switch (long_count) {
  case 0:  { float *p = va_arg(va->ap, float*); *p = x; } break;
  case 1:  { double *p = va_arg(va->ap, double*); *p = x; } break;
  default:  { long double *p = va_arg(va->ap, long double*); *p = x; } break;
  }
  return true;
}
#endif

static bool read_store_string(FILE *fp, int order, bool skip, VaList *va) {
  char *p = skip ? NULL : va_arg(va->ap, char*);
  size_t n = order > 0 ? order : SIZE_MAX;
  for (size_t i = 0; i < n; ++i) {
    int c = fgetc(fp);
    if (c == EOF) {
      if (i == 0)
        return false;
      break;
    }
    if (isspace(c)) {
      ungetc(c, fp);
      break;
    }
    if (p) *p++ = c;
  }
  if (p) *p = '\0';
  return true;
}

void inklamp_scan_format(void) __attribute__((import_module("inklamp"), import_name("format")));

int vfscanf(FILE *restrict fp, const char *restrict format, va_list ap) {
  int count = 0;
  int c;
  VaList va;
  va_copy(va.ap, ap);
  for (const unsigned char *p = (unsigned char*)format; (c = *p) != '\0'; ++p) {
    if (isspace(c)) {
      int next;
      while ((next = fgetc(fp)) != EOF && isspace(next)) {}
      if (next != EOF) ungetc(next, fp);
      continue;
    }

    if (c == '%') {
      c = *(++p);
      if (c != '%') {
        bool skip = c == '*';
        if (skip) c = *(++p);
        int order = 0;
        if (isdigit(c)) {
          order = c - '0';
          while (c = *(++p), isdigit(c))
            order = order * 10 + (c - '0');
        }

        int long_count = 0;
        for (;; c = *(++p)) {
          if (c == 'l')
            ++long_count;
          else if (c == 'h')
            --long_count;
          else if (c == 'L')
            long_count += 2;
          else
            break;
        }

        if (c != 'n') {
          int next = fgetc(fp);
          while (c != 'c' && next != EOF && isspace(next)) next = fgetc(fp);
          if (next == EOF) return count ? count : EOF;
          ungetc(next, fp);
        }
        if (order > 0 && strchr("fFeEgG", c)) inklamp_scan_format();
        switch (c) {
        case 'd': case 'i': case 'u': case 'o': case 'x': case 'X': {
          int base = c == 'i' ? 0 : c == 'o' ? 8 : (c == 'x' || c == 'X') ? 16 : 10;
          if (read_store_llong(fp, base, order, long_count, skip, &va)) {
            if (!skip) ++count;
            continue;
          }
          break;
        }
#ifndef __NO_FLONUM
        case 'f': case 'F': case 'e': case 'E': case 'g': case 'G':
          if (read_store_float(fp, long_count, skip, &va)) {
            if (!skip) ++count;
            continue;
          }
          break;
#endif
        case 'c': {
          char *dest = skip ? NULL : va_arg(va.ap, char*);
          int length = order > 0 ? order : 1;
          for (int i = 0; i < length; i++) {
            int next = fgetc(fp);
            if (next == EOF) return count ? count : EOF;
            if (dest) dest[i] = next;
          }
          if (!skip) ++count;
          continue;
        }
        case 's':
          if (read_store_string(fp, order, skip, &va)) {
            if (!skip) ++count;
            continue;
          }
          break;
        case 'n':
          {
            if (skip) continue;
            long pos = ftell(fp);
            if (pos == -1) {
              // 无法取得当前位置。
            } else {
              int *p = va_arg(va.ap, int*);
              *p = pos;
              // 这一项不计入已赋值数。
              continue;
            }
          }
          break;
        default:
          inklamp_scan_format();
          return count;
        }
        // 输入不匹配。
        return count;
      }
    }

    int in = fgetc(fp);
    if (c != in) {
      if (in == EOF) return count ? count : EOF;
      ungetc(in, fp);
      break;
    }
  }
  return count;
}

/* 库的原版 brk 没有检查内存增长失败。越界时让运行环境结束本组。 */
extern char __heap_base;
static uintptr_t heap_end;
void inklamp_memory_limit(void) __attribute__((import_module("inklamp"), import_name("memory_limit")));

int brk(void *address) {
    uintptr_t next = (uintptr_t)address;
    if (next > 16u * 1024 * 1024) inklamp_memory_limit();
    next = (next + 7) & ~7u;
    unsigned pages = (next + 65535) / 65536;
    unsigned current = __builtin_wasm_memory_size(0);
    if (pages > current && __builtin_wasm_memory_grow(0, pages - current) == (unsigned)-1)
        inklamp_memory_limit();
    heap_end = next;
    return 0;
}

void *sbrk(intptr_t increment) {
    uintptr_t previous = heap_end ? heap_end : (uintptr_t)&__heap_base;
    if (increment < 0 || (uintptr_t)increment > 16u * 1024 * 1024 - previous)
        inklamp_memory_limit();
    brk((void *)(previous + increment));
    return (void *)previous;
}
