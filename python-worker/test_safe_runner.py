import unittest
from safe_runner import execute, SafeExecutionError, SAFE_MODULES

class SafeRunnerTests(unittest.TestCase):
    def test_calculation_and_result(self):
        result = execute({"code": "values = [2, 4, 6]\nresult = sum(values) / len(values)"})
        self.assertIn('result = 4.0', result["output"])

    def test_json_input_and_loop(self):
        result = execute({
            "code": "total = 0\nfor item in data:\n    total += item['amount']\nresult = total",
            "data_json": '[{"amount": 3}, {"amount": 7}]',
        })
        self.assertIn('result = 10', result["output"])

    def test_if_and_safe_math(self):
        result = execute({"code": "x = sqrt(81)\nif x > 8:\n    result = round(x, 2)"})
        self.assertIn('result = 9.0', result["output"])

    def test_import_is_rejected_for_unapproved_module(self):
        with self.assertRaises(SafeExecutionError):
            execute({"code": "import os"})

    def test_attribute_access_to_private_name_is_rejected(self):
        with self.assertRaises(SafeExecutionError):
            execute({"code": "result = data.__class__"})

    def test_unbounded_while_is_rejected(self):
        with self.assertRaises(SafeExecutionError):
            execute({"code": "while True:\n    print('x')"})

    def test_large_range_is_rejected(self):
        with self.assertRaises(SafeExecutionError):
            execute({"code": "for i in range(1001):\n    result = i"})

    def test_safe_standard_library_imports(self):
        result = execute({"code": "import statistics\nfrom datetime import datetime\nresult = {'mean': statistics.mean([2, 4, 6]), 'year': datetime(2025, 1, 1).year}"})
        self.assertIn('mean', result["output"])
        self.assertIn('4', result["output"])

    def test_urlparse_and_xml_imports(self):
        result = execute({"code": "from urllib.parse import urlparse\nfrom xml.etree.ElementTree import fromstring\nurl = urlparse('https://example.com/path').hostname\nnode = fromstring('<root><x>ok</x></root>')\nresult = {'host': url, 'text': node.find('x').text}"})
        self.assertIn('example.com', result["output"])
        self.assertIn('ok', result["output"])

    def test_numpy_import_and_array_methods(self):
        result = execute({"code": "import numpy as np\nvalues = np.array([1, 2, 3])\nresult = {'sum': values.sum(), 'shape': values.shape, 'list': values.tolist()}"})
        self.assertIn('sum', result["output"])
        self.assertIn('6', result["output"])

    def test_pandas_import_and_dataframe_methods(self):
        result = execute({"code": "import pandas as pd\ndf = pd.DataFrame({'price': [10, 20, 30]})\nresult = {'average': df['price'].mean(), 'rows': df.shape[0]}"})
        self.assertIn('20.0', result["output"])

    def test_beautifulsoup_import(self):
        result = execute({"code": "from bs4 import BeautifulSoup\nsoup = BeautifulSoup('<h1>Hello</h1>', 'html.parser')\nresult = soup.find('h1').get_text()"})
        self.assertIn('Hello', result["output"])

    def test_requests_supports_common_http_methods(self):
        self.assertIn('requests', SAFE_MODULES)
        for method in ('get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'request'):
            self.assertIn(method, SAFE_MODULES['requests'])

    def test_requests_post_json_uses_http_post(self):
        from unittest.mock import patch
        from safe_runner import SafeResponse
        expected = {"status": 201, "url": "https://api.example.com/items", "content_type": "application/json", "headers": {"content-type": "application/json"}, "reason": "Created", "text": '{"id":123}'}
        with patch("safe_runner._request_url", return_value=expected) as mocked:
            result = execute({"code": "import requests\nr = requests.post('https://api.example.com/items', json={'name': 'demo'}, headers={'Authorization': 'Bearer test'})\nresult = {'status': r.status_code, 'ok': r.ok, 'item': r.json()['id']}"})
        self.assertIn("201", result["output"])
        self.assertIn("123", result["output"])
        self.assertEqual(mocked.call_args.args[0], "POST")
        self.assertEqual(mocked.call_args.kwargs["json"], {"name": "demo"})

    def test_requests_post_form_data(self):
        from unittest.mock import patch
        expected = {"status": 200, "url": "https://api.example.com/form", "content_type": "application/json", "headers": {}, "reason": "OK", "text": '{"success":true}'}
        with patch("safe_runner._request_url", return_value=expected) as mocked:
            result = execute({"code": "import requests\nr = requests.post('https://api.example.com/form', data={'username': 'demo'})\nresult = r.json()['success']"})
        self.assertIn("true", result["output"])
        self.assertEqual(mocked.call_args.kwargs["data"], {"username": "demo"})

    def test_requests_query_params(self):
        from unittest.mock import patch
        expected = {"status": 200, "url": "https://api.example.com/search", "content_type": "application/json", "headers": {}, "reason": "OK", "text": '{"items": []}'}
        with patch("safe_runner._request_url", return_value=expected) as mocked:
            execute({"code": "import requests\nr = requests.get('https://api.example.com/search', params={'q': 'hello world'})"})
        self.assertEqual(mocked.call_args.kwargs["params"], {"q": "hello world"})

    def test_http_client_sends_json_post_body(self):
        from unittest.mock import patch
        import ipaddress, urllib.parse
        from safe_runner import _request_url
        class FakeResponse:
            status = 201
            reason = "Created"
            def getheader(self, name, default=""):
                return "application/json" if name == "Content-Type" else default
            def getheaders(self):
                return [("Content-Type", "application/json")]
            def read(self, size):
                return b'{"created":true}'
        class FakeConnection:
            def __init__(self, *args, **kwargs): self.request_args = None
            def request(self, *args, **kwargs): self.request_args = (args, kwargs); captured.append(self.request_args)
            def getresponse(self): return FakeResponse()
            def close(self): pass
        captured = []
        parsed = urllib.parse.urlparse("https://api.example.com/items")
        with patch("safe_runner._validate_public_url", return_value=(parsed, ipaddress.ip_address("93.184.216.34"))), patch("safe_runner._PinnedHTTPSConnection", FakeConnection):
            response = _request_url("POST", "https://api.example.com/items", json={"name": "demo"}, headers={"Authorization": "Bearer test"})
        self.assertEqual(captured[0][0][0], "POST")
        self.assertEqual(captured[0][1]["body"], b'{"name":"demo"}')
        self.assertEqual(captured[0][1]["headers"]["Authorization"], "Bearer test")
        self.assertEqual(response["status"], 201)

    def test_http_client_blocks_managed_headers(self):
        from safe_runner import _request_url
        with self.assertRaises(SafeExecutionError):
            _request_url("POST", "https://api.example.com", json={"x": 1}, headers={"Host": "127.0.0.1"})

    def test_private_destination_is_blocked(self):
        from safe_runner import _validate_public_url
        with self.assertRaises(SafeExecutionError):
            _validate_public_url("http://127.0.0.1/admin")

    def test_localhost_is_blocked(self):
        from safe_runner import _validate_public_url
        with self.assertRaises(SafeExecutionError):
            _validate_public_url("http://localhost/")

    def test_fetch_url_is_exposed(self):
        from safe_runner import Interpreter
        interpreter = Interpreter(None)
        self.assertIn("fetch_url", interpreter.functions)

if __name__ == "__main__":
    unittest.main()
