import os
import threading
import time
import unittest
os.environ.setdefault("BROWSER_WORKER_TOKEN", "t" * 64)
import server

class BrowserQueueTests(unittest.TestCase):
    def setUp(self):
        with server.QUEUE_CONDITION:
            server.QUEUE.clear()
            server.ACTIVE = False

    def test_single_slot_can_be_acquired_and_released(self):
        self.assertTrue(server.acquire_browser_slot())
        self.assertTrue(server.ACTIVE)
        server.release_browser_slot()
        self.assertFalse(server.ACTIVE)

    def test_second_job_waits_until_first_releases(self):
        self.assertTrue(server.acquire_browser_slot())
        acquired = []
        def waiter():
            acquired.append(server.acquire_browser_slot())
            if acquired[-1]:
                server.release_browser_slot()
        thread = threading.Thread(target=waiter)
        thread.start()
        time.sleep(0.05)
        self.assertEqual(acquired, [])
        server.release_browser_slot()
        thread.join(timeout=2)
        self.assertEqual(acquired, [True])

if __name__ == "__main__":
    unittest.main()
