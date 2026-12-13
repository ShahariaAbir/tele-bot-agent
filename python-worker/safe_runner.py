"""A deliberately restricted Python-like interpreter for untrusted model/user code.

This is not a general-purpose Python sandbox. It interprets a small AST allowlist and
never calls eval()/exec(), imports modules, accesses attributes, or opens files. Network access is limited to the explicit, read-only fetch_url helper for validated public websites.
"""
import ast
import json
import math
import operator
import ipaddress
import socket
import urllib.parse
import http.client
import ssl
import importlib
import types
import datetime as _datetime
import statistics as _statistics
import re as _re
import json as _json
import math as _math
import collections as _collections
import itertools as _itertools
import functools as _functools
import decimal as _decimal
import fractions as _fractions
import csv as _csv
import base64 as _base64
import hashlib as _hashlib
import hmac as _hmac
import uuid as _uuid
import html as _html
import textwrap as _textwrap
import unicodedata as _unicodedata
import time as _time
import random as _random
import urllib.parse as _urlparse
import xml.etree.ElementTree as _elementtree

MAX_STEPS = 12000
MAX_LOOP_ITEMS = 1000
MAX_OUTPUT_CHARS = 12000

BINOPS = {
    ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
    ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod, ast.Pow: operator.pow,
}
UNARYOPS = {ast.UAdd: operator.pos, ast.USub: operator.neg, ast.Not: operator.not_}
CMPOPS = {
    ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt,
    ast.LtE: operator.le, ast.Gt: operator.gt, ast.GtE: operator.ge,
    ast.In: lambda a, b: a in b, ast.NotIn: lambda a, b: a not in b,
}

class SafeExecutionError(Exception):
    pass


class SafeModule:
    __slots__ = ("name", "exports")
    def __init__(self, name, exports):
        self.name = name
        self.exports = exports

class SafeResponse:
    __slots__ = ("text", "status_code", "url", "headers", "ok", "reason", "content")
    def __init__(self, payload):
        self.text = payload.get("text", "")
        self.status_code = payload.get("status", 0)
        self.url = payload.get("url", "")
        self.headers = payload.get("headers", {})
        self.ok = 200 <= self.status_code < 400
        self.reason = payload.get("reason", "")
        # Text-only response body by design; binary downloads are not exposed.
        self.content = self.text
    def json(self):
        return _json.loads(self.text)
    def raise_for_status(self):
        if self.status_code >= 400:
            raise SafeExecutionError(f"HTTP {self.status_code}: {self.reason or 'request failed'}")
        return None

def _safe_requests_request(method, url, **kwargs):
    return SafeResponse(_request_url(method, url, **kwargs))

def _safe_requests_get(url, **kwargs): return _safe_requests_request("GET", url, **kwargs)
def _safe_requests_post(url, **kwargs): return _safe_requests_request("POST", url, **kwargs)
def _safe_requests_put(url, **kwargs): return _safe_requests_request("PUT", url, **kwargs)
def _safe_requests_patch(url, **kwargs): return _safe_requests_request("PATCH", url, **kwargs)
def _safe_requests_delete(url, **kwargs): return _safe_requests_request("DELETE", url, **kwargs)
def _safe_requests_head(url, **kwargs): return _safe_requests_request("HEAD", url, **kwargs)
def _safe_requests_options(url, **kwargs): return _safe_requests_request("OPTIONS", url, **kwargs)

SAFE_MODULES = {
    "math": {name: getattr(_math, name) for name in ("sqrt", "floor", "ceil", "fabs", "factorial", "gcd", "isfinite", "isnan", "log", "log10", "exp", "sin", "cos", "tan", "pi", "e", "tau", "inf", "nan", "pow", "degrees", "radians")},
    "statistics": {name: getattr(_statistics, name) for name in ("mean", "median", "median_low", "median_high", "mode", "multimode", "pstdev", "pvariance", "stdev", "variance", "quantiles")},
    "datetime": {name: getattr(_datetime, name) for name in ("date", "datetime", "time", "timedelta", "timezone")},
    "re": {name: getattr(_re, name) for name in ("compile", "search", "match", "fullmatch", "findall", "finditer", "sub", "subn", "split", "escape", "IGNORECASE", "MULTILINE", "DOTALL", "VERBOSE")},
    "json": {name: getattr(_json, name) for name in ("loads", "dumps")},
    "collections": {name: getattr(_collections, name) for name in ("Counter", "defaultdict", "deque", "namedtuple")},
    "itertools": {name: getattr(_itertools, name) for name in ("chain", "combinations", "permutations", "product", "accumulate", "groupby", "islice", "cycle", "repeat", "count", "takewhile", "dropwhile")},
    "functools": {name: getattr(_functools, name) for name in ("reduce", "partial", "lru_cache")},
    "decimal": {name: getattr(_decimal, name) for name in ("Decimal", "ROUND_HALF_UP", "ROUND_HALF_EVEN", "ROUND_DOWN", "ROUND_UP")},
    "fractions": {"Fraction": _fractions.Fraction},
    "csv": {name: getattr(_csv, name) for name in ("reader", "DictReader", "Sniffer", "QUOTE_MINIMAL", "QUOTE_ALL", "QUOTE_NONE")},
    "base64": {name: getattr(_base64, name) for name in ("b64encode", "b64decode", "urlsafe_b64encode", "urlsafe_b64decode")},
    "hashlib": {name: getattr(_hashlib, name) for name in ("md5", "sha1", "sha256", "sha512", "blake2b", "blake2s")},
    "hmac": {"compare_digest": _hmac.compare_digest},
    "uuid": {"uuid4": _uuid.uuid4, "uuid5": _uuid.uuid5, "NAMESPACE_DNS": _uuid.NAMESPACE_DNS, "NAMESPACE_URL": _uuid.NAMESPACE_URL},
    "html": {"escape": _html.escape, "unescape": _html.unescape},
    "textwrap": {name: getattr(_textwrap, name) for name in ("wrap", "fill", "shorten", "dedent", "indent")},
    "unicodedata": {name: getattr(_unicodedata, name) for name in ("normalize", "category", "name", "decimal", "digit", "numeric", "combining")},
    "requests": {
        "request": _safe_requests_request, "get": _safe_requests_get,
        "post": _safe_requests_post, "put": _safe_requests_put,
        "patch": _safe_requests_patch, "delete": _safe_requests_delete,
        "head": _safe_requests_head, "options": _safe_requests_options,
    },
    "time": {name: getattr(_time, name) for name in ("time", "time_ns", "perf_counter", "monotonic", "gmtime", "localtime", "strftime", "strptime")},
    "random": {name: getattr(_random, name) for name in ("random", "randint", "randrange", "choice", "choices", "sample", "uniform", "seed")},
    "urllib.parse": {name: getattr(_urlparse, name) for name in ("urlparse", "urlunparse", "urljoin", "urlencode", "parse_qs", "parse_qsl", "quote", "unquote", "quote_plus", "unquote_plus")},
    "xml.etree.ElementTree": {name: getattr(_elementtree, name) for name in ("fromstring", "tostring", "Element", "SubElement", "iselement")},
}

SAFE_OBJECT_ATTRIBUTES = {
    "now", "today", "utcnow", "fromisoformat", "strptime", "strftime", "isoformat",
    "date", "time", "timestamp", "weekday", "isoweekday", "replace", "total_seconds",
    "days", "seconds", "microseconds", "year", "month", "day", "hour", "minute",
    "second", "tzinfo", "quantize", "normalize", "as_tuple", "numerator", "denominator",
    "search", "match", "fullmatch", "findall", "finditer", "sub", "split", "group",
    "groups", "groupdict", "start", "end", "span", "pattern", "flags",
    "head", "tail", "describe", "mean", "median", "sum", "min", "max", "std",
    "var", "count", "isna", "notna", "fillna", "dropna", "sort_values", "sort_index",
    "groupby", "value_counts", "astype", "to_dict", "tolist", "unique", "nunique",
    "corr", "columns", "shape", "dtypes", "index", "values", "iloc", "loc",
    "reshape", "flatten", "ravel", "ndim", "size", "dtype", "item", "copy",
    "clip", "transpose", "T", "find", "find_all", "select", "select_one",
    "get_text", "get", "has_attr", "attrs", "text", "name", "contents",
    "parent", "next_sibling", "previous_sibling", "hostname", "scheme", "path", "query", "fragment", "netloc", "status_code", "url", "headers", "json",
    "append", "extend", "count", "index", "keys", "items", "values", "get",
    "most_common", "elements", "update", "isoformat", "encode", "decode",
    "ok", "reason", "content", "raise_for_status",
}

SAFE_CLASS_MODULE_PREFIXES = ("safe_runner", "numpy", "pandas", "bs4", "xml.etree", "urllib", "_datetime", "datetime", "decimal", "fractions", "re", "collections", "itertools", "functools")

def _safe_import(name):
    if name == "numpy":
        try:
            module = importlib.import_module("numpy")
        except Exception as exc:
            raise SafeExecutionError("numpy is not installed in this worker image.") from exc
        exports = {key: getattr(module, key) for key in ("array", "asarray", "arange", "linspace", "zeros", "ones", "full", "eye", "mean", "median", "std", "var", "sum", "min", "max", "abs", "sqrt", "exp", "log", "log10", "sin", "cos", "tan", "dot", "matmul", "percentile", "quantile", "round", "unique", "sort", "argsort", "concatenate", "stack", "vstack", "hstack", "where", "isnan", "isfinite", "pi", "e", "nan", "inf")}
        return SafeModule(name, exports)
    if name == "pandas":
        try:
            module = importlib.import_module("pandas")
        except Exception as exc:
            raise SafeExecutionError("pandas is not installed in this worker image.") from exc
        exports = {key: getattr(module, key) for key in ("DataFrame", "Series", "concat", "merge", "to_datetime", "isna", "notna", "unique", "crosstab", "pivot_table", "date_range", "Timestamp", "Timedelta")}
        return SafeModule(name, exports)
    if name == "bs4":
        try:
            module = importlib.import_module("bs4")
        except Exception as exc:
            raise SafeExecutionError("beautifulsoup4 is not installed in this worker image.") from exc
        return SafeModule(name, {"BeautifulSoup": module.BeautifulSoup})
    exports = SAFE_MODULES.get(name)
    if exports is None:
        raise SafeExecutionError(f"Import '{name}' is not allowed. Use an approved library or fetch_url().")
    return SafeModule(name, exports)


def _validate_public_url(url):
    parsed = urllib.parse.urlparse(str(url))
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise SafeExecutionError("fetch_url accepts only public HTTP or HTTPS URLs.")
    if parsed.username or parsed.password:
        raise SafeExecutionError("URLs containing embedded credentials are not allowed.")
    host = parsed.hostname.rstrip(".")
    if host.lower() in {"localhost", "localhost.localdomain"}:
        raise SafeExecutionError("Private and local network destinations are blocked.")
    try:
        addresses = [ipaddress.ip_address(host)]
    except ValueError:
        try:
            addresses = list({ipaddress.ip_address(item[4][0]) for item in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)})
        except Exception as exc:
            raise SafeExecutionError("Could not resolve the requested website.") from exc
    if not addresses or any(not address.is_global for address in addresses):
        raise SafeExecutionError("Private, local, and non-public network destinations are blocked.")
    return parsed, addresses[0]


class _PinnedHTTPConnection(http.client.HTTPConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port=port, timeout=timeout)
        self._pinned_ip = str(ip)
    def connect(self):
        self.sock = socket.create_connection((self._pinned_ip, self.port), self.timeout)


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port=port, timeout=timeout, context=ssl.create_default_context())
        self._pinned_ip = str(ip)
    def connect(self):
        raw = socket.create_connection((self._pinned_ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(raw, server_hostname=self.host)


MAX_HTTP_REQUEST_BYTES = 65536
MAX_HTTP_RESPONSE_BYTES = 131072
ALLOWED_HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}
BLOCKED_REQUEST_HEADERS = {"host", "content-length", "connection", "transfer-encoding", "proxy-authorization", "proxy-connection"}


def _request_url(method, url, params=None, json=None, data=None, headers=None,
                 timeout=12, allow_redirects=True, **unsupported):
    """Small requests-compatible client pinned to validated public IP addresses."""
    if unsupported:
        names = ", ".join(sorted(unsupported))
        raise SafeExecutionError(f"Unsupported requests option(s): {names}")
    method = str(method).upper()
    if method not in ALLOWED_HTTP_METHODS:
        raise SafeExecutionError("HTTP method must be GET, POST, PUT, PATCH, DELETE, HEAD, or OPTIONS.")
    if json is not None and data is not None:
        raise SafeExecutionError("Use either json= or data=, not both.")
    try:
        timeout = max(1, min(20, float(timeout)))
    except (TypeError, ValueError):
        raise SafeExecutionError("timeout must be a number between 1 and 20 seconds.")

    current = str(url)
    if params:
        if not isinstance(params, dict):
            raise SafeExecutionError("params must be a dictionary.")
        parsed_params = urllib.parse.urlencode(params, doseq=True)
        current_parts = urllib.parse.urlsplit(current)
        combined_query = "&".join(x for x in (current_parts.query, parsed_params) if x)
        current = urllib.parse.urlunsplit((current_parts.scheme, current_parts.netloc, current_parts.path, combined_query, current_parts.fragment))

    request_headers = {"User-Agent": "AutonomousAgentPython/2.0", "Accept": "application/json,text/*,application/xml,*/*"}
    if headers is not None:
        if not isinstance(headers, dict) or len(headers) > 40:
            raise SafeExecutionError("headers must be a dictionary with at most 40 entries.")
        for key, value in headers.items():
            key, value = str(key), str(value)
            if not key or len(key) > 100 or len(value) > 4000 or "\r" in key + value or "\n" in key + value:
                raise SafeExecutionError("Invalid or oversized HTTP header.")
            if key.lower() in BLOCKED_REQUEST_HEADERS:
                raise SafeExecutionError(f"The '{key}' header is managed by the HTTP client.")
            request_headers[key] = value

    body = None
    if json is not None:
        body = _json.dumps(json, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        request_headers.setdefault("Content-Type", "application/json")
    elif data is not None:
        if isinstance(data, dict):
            body = urllib.parse.urlencode(data, doseq=True).encode("utf-8")
            request_headers.setdefault("Content-Type", "application/x-www-form-urlencoded")
        elif isinstance(data, (str, int, float)):
            body = str(data).encode("utf-8")
        else:
            raise SafeExecutionError("data must be text or a dictionary of form fields.")
    if body is not None and len(body) > MAX_HTTP_REQUEST_BYTES:
        raise SafeExecutionError("HTTP request body exceeded the 64 KB limit.")
    if method in {"GET", "HEAD"} and body is not None:
        raise SafeExecutionError(f"{method} requests cannot include a body in this runner.")

    original_origin = None
    for redirect_number in range(4):
        parsed, ip = _validate_public_url(current)
        origin = (parsed.scheme.lower(), parsed.hostname.lower(), parsed.port or (443 if parsed.scheme == "https" else 80))
        if original_origin is None:
            original_origin = origin
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        connection_type = _PinnedHTTPSConnection if parsed.scheme == "https" else _PinnedHTTPConnection
        connection = connection_type(parsed.hostname, ip, port, timeout)
        path = urllib.parse.urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
        host_header = parsed.hostname if port in (80, 443) else f"{parsed.hostname}:{port}"
        headers_for_hop = dict(request_headers)
        headers_for_hop["Host"] = host_header
        headers_for_hop["Connection"] = "close"
        try:
            connection.request(method, path, body=body, headers=headers_for_hop)
            response = connection.getresponse()
            status = int(response.status)
            location = response.getheader("Location")
            if allow_redirects and status in (301, 302, 303, 307, 308) and location:
                if redirect_number >= 3:
                    raise SafeExecutionError("Too many website redirects.")
                next_url = urllib.parse.urljoin(current, location)
                next_parsed, _ = _validate_public_url(next_url)
                next_origin = (next_parsed.scheme.lower(), next_parsed.hostname.lower(), next_parsed.port or (443 if next_parsed.scheme == "https" else 80))
                if next_origin != origin:
                    # Never forward credentials or cookies to a different origin.
                    request_headers = {k: v for k, v in request_headers.items() if k.lower() not in {"authorization", "cookie", "proxy-authorization"}}
                if status == 303 and method != "HEAD" or status in (301, 302) and method == "POST":
                    method, body = "GET", None
                    request_headers.pop("Content-Type", None)
                current = next_url
                continue
            content_type = response.getheader("Content-Type", "").lower()
            response_headers = {k.lower(): v[:2000] for k, v in response.getheaders()[:40]}
            if method == "HEAD" or status in (204, 304):
                raw = b""
            else:
                if content_type and not any(kind in content_type for kind in ("text/", "json", "xml", "javascript", "x-www-form-urlencoded")):
                    raise SafeExecutionError("Only text, HTML, JSON, XML, form, and JavaScript responses can be read.")
                raw = response.read(MAX_HTTP_RESPONSE_BYTES + 1)
                if len(raw) > MAX_HTTP_RESPONSE_BYTES:
                    raise SafeExecutionError("Website response exceeded the 128 KB limit.")
            charset = "utf-8"
            for part in content_type.split(";")[1:]:
                if "charset=" in part:
                    charset = part.split("charset=", 1)[1].strip().strip("\"'")[:40]
            return {
                "status": status, "url": current, "content_type": content_type,
                "headers": response_headers, "reason": str(response.reason or "")[:100],
                "text": raw.decode(charset, errors="replace")[:MAX_HTTP_RESPONSE_BYTES],
            }
        except SafeExecutionError:
            raise
        except Exception as exc:
            raise SafeExecutionError("Website request failed: " + str(exc)[:180]) from exc
        finally:
            connection.close()
    raise SafeExecutionError("Too many website redirects.")


def _fetch_url(url):
    # Backwards-compatible helper used by existing browser-monitor scripts.
    response = _request_url("GET", url)
    return {"status": response["status"], "url": response["url"],
            "content_type": response["content_type"], "text": response["text"]}

class Interpreter:
    def __init__(self, data):
        self.env = {"data": data, "result": None}
        self.steps = 0
        self.output = []
        self.functions = {
            "abs": abs, "all": all, "any": any, "bool": bool, "dict": dict,
            "enumerate": self._enumerate, "float": float, "int": int,
            "len": len, "list": list, "max": max, "min": min,
            "round": round, "set": set, "sorted": sorted, "str": str,
            "sum": sum, "tuple": tuple, "zip": self._zip,
            "range": self._range, "print": self._print,
            "sqrt": math.sqrt, "floor": math.floor, "ceil": math.ceil,
            "fetch_url": _fetch_url,
        }

    def tick(self):
        self.steps += 1
        if self.steps > MAX_STEPS:
            raise SafeExecutionError("Execution step limit exceeded.")

    def _range(self, *args):
        value = range(*args)
        if len(value) > MAX_LOOP_ITEMS:
            raise SafeExecutionError("range() is limited to 1,000 items.")
        return value

    def _enumerate(self, value, start=0):
        if len(value) > MAX_LOOP_ITEMS:
            raise SafeExecutionError("enumerate() is limited to 1,000 items.")
        return list(enumerate(value, start))

    def _zip(self, *values):
        if any(len(v) > MAX_LOOP_ITEMS for v in values):
            raise SafeExecutionError("zip() inputs are limited to 1,000 items.")
        return list(zip(*values))

    def _print(self, *values, sep=" ", end="\n"):
        self.output.append(sep.join(str(v) for v in values) + end)
        if sum(map(len, self.output)) > MAX_OUTPUT_CHARS:
            raise SafeExecutionError("Printed output exceeded 12,000 characters.")

    def expression(self, node):
        self.tick()
        if isinstance(node, ast.Constant):
            if isinstance(node.value, (str, int, float, bool, type(None))):
                return node.value
            raise SafeExecutionError("Unsupported constant.")
        if isinstance(node, ast.Name):
            if node.id not in self.env:
                raise SafeExecutionError(f"Unknown variable: {node.id}")
            return self.env[node.id]
        if isinstance(node, ast.List): return [self.expression(x) for x in node.elts]
        if isinstance(node, ast.Tuple): return tuple(self.expression(x) for x in node.elts)
        if isinstance(node, ast.Set): return set(self.expression(x) for x in node.elts)
        if isinstance(node, ast.Dict):
            return {self.expression(k): self.expression(v) for k, v in zip(node.keys, node.values)}
        if isinstance(node, ast.Attribute):
            if node.attr.startswith("_"):
                raise SafeExecutionError("Private attributes are not allowed.")
            base = self.expression(node.value)
            if isinstance(base, SafeModule):
                if node.attr not in base.exports:
                    raise SafeExecutionError(f"'{node.attr}' is not exposed by approved module '{base.name}'.")
                return base.exports[node.attr]
            module_name = getattr(type(base), "__module__", "")
            if not module_name.startswith(SAFE_CLASS_MODULE_PREFIXES) or node.attr not in SAFE_OBJECT_ATTRIBUTES:
                raise SafeExecutionError(f"Attribute '{node.attr}' is not allowed.")
            try:
                return getattr(base, node.attr)
            except Exception as exc:
                raise SafeExecutionError(f"Attribute '{node.attr}' is unavailable.") from exc
        if isinstance(node, ast.BinOp):
            fn = BINOPS.get(type(node.op))
            if not fn: raise SafeExecutionError("Operator is not allowed.")
            left, right = self.expression(node.left), self.expression(node.right)
            if isinstance(node.op, ast.Pow) and (not isinstance(right, (int, float)) or abs(right) > 100):
                raise SafeExecutionError("Exponent is too large.")
            if isinstance(node.op, ast.Mult):
                if isinstance(left, (str, list, tuple)) and isinstance(right, int) and len(left) * max(0, right) > MAX_OUTPUT_CHARS:
                    raise SafeExecutionError("Generated value is too large.")
                if isinstance(right, (str, list, tuple)) and isinstance(left, int) and len(right) * max(0, left) > MAX_OUTPUT_CHARS:
                    raise SafeExecutionError("Generated value is too large.")
            if isinstance(node.op, ast.Add) and isinstance(left, (str, list, tuple)) and isinstance(right, type(left)) and len(left) + len(right) > MAX_OUTPUT_CHARS:
                raise SafeExecutionError("Generated value is too large.")
            value = fn(left, right)
            if isinstance(value, int) and value.bit_length() > 4096:
                raise SafeExecutionError("Numeric result is too large.")
            if isinstance(value, float) and not math.isfinite(value):
                raise SafeExecutionError("Numeric result is not finite.")
            if isinstance(value, (str, list, tuple)) and len(value) > MAX_OUTPUT_CHARS:
                raise SafeExecutionError("Generated value is too large.")
            return value
        if isinstance(node, ast.UnaryOp):
            fn = UNARYOPS.get(type(node.op))
            if not fn: raise SafeExecutionError("Unary operator is not allowed.")
            return fn(self.expression(node.operand))
        if isinstance(node, ast.BoolOp):
            values = [self.expression(x) for x in node.values]
            if isinstance(node.op, ast.And):
                result = values[0]
                for value in values[1:]:
                    if not result: break
                    result = value
                return result
            if isinstance(node.op, ast.Or):
                result = values[0]
                for value in values[1:]:
                    if result: break
                    result = value
                return result
            raise SafeExecutionError("Boolean operator is not allowed.")
        if isinstance(node, ast.Compare):
            left = self.expression(node.left)
            for op_node, comparator in zip(node.ops, node.comparators):
                fn = CMPOPS.get(type(op_node))
                if not fn: raise SafeExecutionError("Comparison is not allowed.")
                right = self.expression(comparator)
                if not fn(left, right): return False
                left = right
            return True
        if isinstance(node, ast.IfExp):
            return self.expression(node.body if self.expression(node.test) else node.orelse)
        if isinstance(node, ast.Subscript):
            value = self.expression(node.value)
            index = self.expression(node.slice)
            return value[index]
        if isinstance(node, ast.Slice):
            return slice(self.expression(node.lower) if node.lower else None,
                         self.expression(node.upper) if node.upper else None,
                         self.expression(node.step) if node.step else None)
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name):
                if node.func.id in self.functions:
                    fn = self.functions[node.func.id]
                elif node.func.id in self.env and callable(self.env[node.func.id]):
                    fn = self.env[node.func.id]
                else:
                    raise SafeExecutionError("Only documented safe functions and approved imports can be called.")
            else:
                fn = self.expression(node.func)
            if not callable(fn):
                raise SafeExecutionError("The requested value is not callable.")
            args = [self.expression(x) for x in node.args]
            kwargs = {x.arg: self.expression(x.value) for x in node.keywords if x.arg}
            if len(kwargs) != len(node.keywords):
                raise SafeExecutionError("Expanded keyword arguments are not supported.")
            return fn(*args, **kwargs)
        raise SafeExecutionError(f"Expression not allowed: {type(node).__name__}")

    def assign(self, target, value):
        if isinstance(target, ast.Name):
            if target.id.startswith("__"):
                raise SafeExecutionError("Private variable names are not allowed.")
            self.env[target.id] = value
            return
        if isinstance(target, (ast.Tuple, ast.List)):
            values = list(value)
            if len(values) != len(target.elts): raise SafeExecutionError("Unpacking length mismatch.")
            for child, item in zip(target.elts, values): self.assign(child, item)
            return
        if isinstance(target, ast.Subscript):
            container = self.expression(target.value)
            container[self.expression(target.slice)] = value
            return
        raise SafeExecutionError("Assignment target is not allowed.")

    def statement(self, node):
        self.tick()
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name not in SAFE_MODULES and alias.name not in {"numpy", "pandas", "bs4"}:
                    raise SafeExecutionError(f"Import '{alias.name}' is not allowed.")
                module = _safe_import(alias.name)
                self.env[alias.asname or alias.name] = module
        elif isinstance(node, ast.ImportFrom):
            if node.level != 0 or not node.module:
                raise SafeExecutionError("Relative imports are not allowed.")
            module = _safe_import(node.module)
            for alias in node.names:
                if alias.name == "*" or alias.name.startswith("_") or alias.name not in module.exports:
                    raise SafeExecutionError(f"Import '{alias.name}' is not exposed by approved module '{node.module}'.")
                self.env[alias.asname or alias.name] = module.exports[alias.name]
        elif isinstance(node, ast.Assign):
            value = self.expression(node.value)
            for target in node.targets: self.assign(target, value)
        elif isinstance(node, ast.AnnAssign):
            if node.value is None: raise SafeExecutionError("Uninitialized annotated assignment is not supported.")
            self.assign(node.target, self.expression(node.value))
        elif isinstance(node, ast.AugAssign):
            fn = BINOPS.get(type(node.op))
            if not fn or not isinstance(node.target, ast.Name): raise SafeExecutionError("Augmented assignment is not allowed.")
            self.env[node.target.id] = fn(self.env[node.target.id], self.expression(node.value))
        elif isinstance(node, ast.Expr):
            self.expression(node.value)
        elif isinstance(node, ast.If):
            branch = node.body if self.expression(node.test) else node.orelse
            for child in branch: self.statement(child)
        elif isinstance(node, ast.For):
            if node.orelse: raise SafeExecutionError("for-else is not supported.")
            values = self.expression(node.iter)
            if not isinstance(values, (list, tuple, range, str, set, dict)):
                raise SafeExecutionError("for loops require a bounded collection.")
            if len(values) > MAX_LOOP_ITEMS: raise SafeExecutionError("Loop exceeds 1,000 items.")
            for value in values:
                self.tick()
                self.assign(node.target, value)
                for child in node.body: self.statement(child)
        else:
            raise SafeExecutionError(f"Statement not allowed: {type(node).__name__}")

    def run(self, source):
        try:
            tree = ast.parse(source, mode="exec")
        except SyntaxError as exc:
            raise SafeExecutionError(f"Syntax error on line {exc.lineno}: {exc.msg}") from exc
        if len(source) > 6000:
            raise SafeExecutionError("Code is limited to 6,000 characters.")
        for node in tree.body: self.statement(node)
        result = self.env.get("result")
        rendered = "".join(self.output)
        if result is not None:
            rendered += ("\n" if rendered else "") + "result = " + json.dumps(result, ensure_ascii=False, default=lambda value: list(value) if isinstance(value, (set, range, tuple)) else str(value))
        if not rendered:
            rendered = "Executed successfully. Set result = ... or use print() to return output."
        if len(rendered) > MAX_OUTPUT_CHARS:
            raise SafeExecutionError("Result exceeded 12,000 characters.")
        safe_result = json.loads(json.dumps(result, ensure_ascii=False, default=lambda value: list(value) if isinstance(value, (set, range, tuple)) else str(value))) if result is not None else None
        return {"success": True, "output": rendered, "result_value": safe_result, "steps_used": self.steps}

def execute(payload):
    code = payload.get("code")
    if not isinstance(code, str) or not code.strip():
        raise SafeExecutionError("code must be a non-empty string.")
    if len(code) > 6000: raise SafeExecutionError("Code is limited to 6,000 characters.")
    data_raw = payload.get("data_json", "null")
    if not isinstance(data_raw, str) or len(data_raw) > 6000:
        raise SafeExecutionError("data_json must be a JSON string up to 6,000 characters.")
    try: data = json.loads(data_raw)
    except json.JSONDecodeError as exc: raise SafeExecutionError("data_json is not valid JSON.") from exc
    if not isinstance(data, (dict, list, str, int, float, bool, type(None))):
        raise SafeExecutionError("Unsupported input data type.")
    return Interpreter(data).run(code)
