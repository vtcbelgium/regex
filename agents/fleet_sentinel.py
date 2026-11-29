"""
OTHRYS Fleet Sentinel - Live vital checks for deployed services.
Monitors health endpoints and privacy compliance for Regex Tester & Visual Explainer.
"""

import unittest
from unittest.mock import patch, MagicMock
import urllib.request
import urllib.error
import json
import time
from datetime import datetime, timezone


class FleetSentinel:
    """
    Monitors live vital checks for OTHRYS services.
    Ensures privacy compliance and service availability.
    """

    def __init__(self):
        self.services = {
            'regex_tester': {
                'url': 'https://regex.othrys.be/',
                'privacy_url': 'https://othrys.be/legal/privacy',
                'expected_status': 200
            },
            'visual_explainer': {
                'url': 'https://regex.othrys.be/',
                'privacy_url': 'https://othrys.be/legal/privacy',
                'expected_status': 200
            }
        }
        self.results = {}

    def check_url(self, url, expected_status=200, timeout=10):
        """
        Check if a URL returns the expected HTTP status code.
        Returns tuple of (success: bool, status_code: int, error: str or None)
        """
        try:
            request = urllib.request.Request(url, method='GET')
            request.add_header('User-Agent', 'FleetSentinel/1.0')
            
            with urllib.request.urlopen(request, timeout=timeout) as response:
                status_code = response.status
                if status_code == expected_status:
                    return (True, status_code, None)
                else:
                    return (False, status_code, f"Expected {expected_status}, got {status_code}")
        except urllib.error.HTTPError as e:
            return (False, e.code, f"HTTP Error {e.code}: {e.reason}")
        except urllib.error.URLError as e:
            return (False, 0, f"URL Error: {e.reason}")
        except Exception as e:
            return (False, 0, f"Error: {str(e)}")

    def check_privacy_link(self, privacy_url):
        """
        Check if privacy link is accessible.
        Returns tuple of (success: bool, status_code: int, error: str or None)
        """
        return self.check_url(privacy_url, expected_status=200)

    def run_vital_check(self, service_name):
        """
        Run a complete vital check for a service.
        Returns dict with check results.
        """
        if service_name not in self.services:
            return {
                'service': service_name,
                'status': 'unknown',
                'error': 'Service not found'
            }

        service = self.services[service_name]
        results = {
            'service': service_name,
            'timestamp': datetime.now(timezone.utc).isoformat(),
            'checks': {},
            'status': 'healthy'
        }

        # Check main service URL
        main_success, main_status, main_error = self.check_url(
            service['url'], 
            service['expected_status']
        )
        results['checks']['main_url'] = {
            'url': service['url'],
            'success': main_success,
            'status_code': main_status,
            'error': main_error
        }
        if not main_success:
            results['status'] = 'unhealthy'

        # Check privacy link
        privacy_success, privacy_status, privacy_error = self.check_privacy_link(
            service['privacy_url']
        )
        results['checks']['privacy_link'] = {
            'url': service['privacy_url'],
            'success': privacy_success,
            'status_code': privacy_status,
            'error': privacy_error
        }
        if not privacy_success:
            results['status'] = 'unhealthy'

        self.results[service_name] = results
        return results

    def run_all_checks(self):
        """
        Run vital checks for all monitored services.
        Returns dict of all results.
        """
        all_results = {}
        for service_name in self.services:
            all_results[service_name] = self.run_vital_check(service_name)
        return all_results

    def get_status(self):
        """
        Get current status of all services.
        Returns dict with service statuses.
        """
        return {
            'timestamp': datetime.now(timezone.utc).isoformat(),
            'services': {
                name: result.get('status', 'unknown')
                for name, result in self.results.items()
            }
        }


class TestFleetSentinel(unittest.TestCase):
    """Unit tests for FleetSentinel class."""

    def setUp(self):
        """Set up test fixtures."""
        self.sentinel = FleetSentinel()

    @patch('urllib.request.urlopen')
    def test_check_url_success(self, mock_urlopen):
        """Test successful URL check."""
        mock_response = MagicMock()
        mock_response.status = 200
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        success, status, error = self.sentinel.check_url('https://example.com')
        
        self.assertTrue(success)
        self.assertEqual(status, 200)
        self.assertIsNone(error)

    @patch('urllib.request.urlopen')
    def test_check_url_http_error(self, mock_urlopen):
        """Test URL check with HTTP error."""
        mock_urlopen.side_effect = urllib.error.HTTPError(
            'https://example.com', 402, 'Payment Required', {}, None
        )

        success, status, error = self.sentinel.check_url('https://example.com')
        
        self.assertFalse(success)
        self.assertEqual(status, 402)
        self.assertIn('402', error)

    @patch('urllib.request.urlopen')
    def test_check_url_timeout(self, mock_urlopen):
        """Test URL check with timeout."""
        mock_urlopen.side_effect = urllib.error.URLError('Connection timed out')

        success, status, error = self.sentinel.check_url('https://example.com', timeout=5)
        
        self.assertFalse(success)
        self.assertEqual(status, 0)
        self.assertIn('Error', error)

    @patch.object(FleetSentinel, 'check_url')
    def test_run_vital_check_healthy(self, mock_check_url):
        """Test vital check for healthy service."""
        mock_check_url.side_effect = [
            (True, 200, None),  # main URL success
            (True, 200, None)   # privacy link success
        ]

        result = self.sentinel.run_vital_check('regex_tester')
        
        self.assertEqual(result['status'], 'healthy')
        self.assertTrue(result['checks']['main_url']['success'])
        self.assertTrue(result['checks']['privacy_link']['success'])

    @patch.object(FleetSentinel, 'check_url')
    def test_run_vital_check_unhealthy_privacy(self, mock_check_url):
        """Test vital check when privacy link fails."""
        mock_check_url.side_effect = [
            (True, 200, None),  # main URL success
            (False, 402, 'HTTP Error 402: Payment Required')  # privacy link fails
        ]

        result = self.sentinel.run_vital_check('regex_tester')
        
        self.assertEqual(result['status'], 'unhealthy')
        self.assertTrue(result['checks']['main_url']['success'])
        self.assertFalse(result['checks']['privacy_link']['success'])

    @patch.object(FleetSentinel, 'check_url')
    def test_run_vital_check_unhealthy_main(self, mock_check_url):
        """Test vital check when main URL fails."""
        mock_check_url.side_effect = [
            (False, 500, 'HTTP Error 500: Internal Server Error'),  # main URL fails
            (True, 200, None)   # privacy link success
        ]

        result = self.sentinel.run_vital_check('regex_tester')
        
        self.assertEqual(result['status'], 'unhealthy')
        self.assertFalse(result['checks']['main_url']['success'])
        self.assertTrue(result['checks']['privacy_link']['success'])

    def test_run_vital_check_unknown_service(self):
        """Test vital check for unknown service."""
        result = self.sentinel.run_vital_check('unknown_service')
        
        self.assertEqual(result['status'], 'unknown')
        self.assertIn('error', result)

    @patch.object(FleetSentinel, 'run_vital_check')
    def test_run_all_checks(self, mock_run_vital_check):
        """Test running checks for all services."""
        mock_run_vital_check.side_effect = [
            {'service': 'regex_tester', 'status': 'healthy', 'checks': {}},
            {'service': 'visual_explainer', 'status': 'healthy', 'checks': {}}
        ]

        results = self.sentinel.run_all_checks()
        
        self.assertIn('regex_tester', results)
        self.assertIn('visual_explainer', results)
        self.assertEqual(results['regex_tester']['status'], 'healthy')
        self.assertEqual(results['visual_explainer']['status'], 'healthy')

    def test_get_status(self):
        """Test getting current status."""
        self.sentinel.results = {
            'regex_tester': {'status': 'healthy'},
            'visual_explainer': {'status': 'unhealthy'}
        }

        status = self.sentinel.get_status()
        
        self.assertIn('timestamp', status)
        self.assertEqual(status['services']['regex_tester'], 'healthy')
        self.assertEqual(status['services']['visual_explainer'], 'unhealthy')

    @patch.object(FleetSentinel, 'check_url')
    def test_privacy_link_402_detection(self, mock_check_url):
        """Test detection of 402 Payment Required on privacy link."""
        mock_check_url.return_value = (False, 402, 'HTTP Error 402: Payment Required')

        success, status, error = self.sentinel.check_privacy_link('https://othrys.be/legal/privacy')
        
        self.assertFalse(success)
        self.assertEqual(status, 402)
        self.assertIn('402', error)


if __name__ == '__main__':
    unittest.main()
