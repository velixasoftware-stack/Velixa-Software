import 'dart:convert';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:http/http.dart' as http;
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

/// Velixa LIMS mobile app: the full LIMS (lims.thevelixa.in) in a phone-
/// friendly shell, plus phone features the website asks for through the
/// bridge in client/src/utils/nativeApp.js - save/share files, print, and
/// scan barcodes with the camera.
const String kHome = 'https://lims.thevelixa.in/';
const Set<String> kOwnHosts = {'lims.thevelixa.in', 'velixa-lims-sg.onrender.com'};
const Color kBrand = Color(0xFF0F766E);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(statusBarColor: kBrand, statusBarIconBrightness: Brightness.light));
  runApp(const VelixaLimsApp());
}

class VelixaLimsApp extends StatelessWidget {
  const VelixaLimsApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Velixa LIMS',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(colorScheme: ColorScheme.fromSeed(seedColor: kBrand), useMaterial3: true),
      home: const LimsShell(),
    );
  }
}

class LimsShell extends StatefulWidget {
  const LimsShell({super.key});

  @override
  State<LimsShell> createState() => _LimsShellState();
}

class _LimsShellState extends State<LimsShell> {
  InAppWebViewController? _web;
  late final PullToRefreshController _pull;
  double _progress = 0;
  bool _offline = false;

  @override
  void initState() {
    super.initState();
    _pull = PullToRefreshController(
      settings: PullToRefreshSettings(color: kBrand),
      onRefresh: () async => _web?.reload(),
    );
  }

  /// Links that belong in another app (phone, WhatsApp, email, maps) or another site.
  Future<bool> _openOutside(Uri uri) async {
    final scheme = uri.scheme.toLowerCase();
    final external = !['http', 'https', 'about', 'data', 'blob', 'javascript'].contains(scheme) ||
        (uri.host.isNotEmpty && !kOwnHosts.contains(uri.host));
    if (!external) return false;
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication)) {
      _toast('No app found to open this link');
    }
    return true;
  }

  bool _isReportPdf(Uri uri) => kOwnHosts.contains(uri.host) && RegExp(r'/public/reports/[a-f0-9]{32}/pdf$').hasMatch(uri.path);

  /// The report PDF (Download PDF): saved, then the Share sheet.
  Future<void> _downloadAndShare(Uri uri) async {
    _toast('Downloading report…');
    try {
      final res = await http.get(uri).timeout(const Duration(seconds: 60));
      if (res.statusCode != 200) throw Exception('Server returned ${res.statusCode}');
      final name = RegExp(r'filename="([^"]+)"').firstMatch(res.headers['content-disposition'] ?? '')?.group(1) ?? 'Report.pdf';
      await _shareBytes(res.bodyBytes, name, 'application/pdf');
    } catch (e) {
      _toast('Could not download: $e');
    }
  }

  Future<void> _shareBytes(List<int> bytes, String filename, String mime) async {
    final dir = await getTemporaryDirectory();
    final safe = filename.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
    final file = File('${dir.path}/$safe');
    await file.writeAsBytes(bytes, flush: true);
    await SharePlus.instance.share(ShareParams(files: [XFile(file.path, mimeType: mime, name: safe)], title: safe));
  }

  void _toast(String msg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(msg), duration: const Duration(seconds: 3)));
  }

  void _addBridge(InAppWebViewController c) {
    // Website -> app: save/share a file it downloaded (Excel, PDF ...).
    c.addJavaScriptHandler(handlerName: 'saveFile', callback: (args) async {
      final m = Map<String, dynamic>.from(args.first as Map);
      await _shareBytes(base64Decode(m['data'] as String), (m['filename'] as String?) ?? 'file', (m['mime'] as String?) ?? 'application/octet-stream');
      return true;
    });
    // Website -> app: scan a barcode with the camera; returns the text ('' if cancelled).
    c.addJavaScriptHandler(handlerName: 'scanBarcode', callback: (args) async {
      if (!mounted) return '';
      final code = await Navigator.of(context).push<String>(MaterialPageRoute(builder: (_) => const ScannerPage()));
      return code ?? '';
    });
    // Website -> app: print the page (Android print service: printer or Save as PDF).
    c.addJavaScriptHandler(handlerName: 'print', callback: (args) async {
      await c.printCurrentPage();
      return true;
    });
  }

  Future<void> _back() async {
    if (_web != null && await _web!.canGoBack()) {
      await _web!.goBack();
      return;
    }
    if (!mounted) return;
    final exit = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Exit Velixa LIMS?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Stay')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Exit')),
        ],
      ),
    );
    if (exit == true) SystemNavigator.pop();
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) { if (!didPop) _back(); },
      child: Scaffold(
        backgroundColor: Colors.white,
        body: SafeArea(
          child: Stack(children: [
            InAppWebView(
              initialUrlRequest: URLRequest(url: WebUri(kHome)),
              pullToRefreshController: _pull,
              initialSettings: InAppWebViewSettings(
                javaScriptEnabled: true,
                domStorageEnabled: true,
                databaseEnabled: true,
                useShouldOverrideUrlLoading: true,
                javaScriptCanOpenWindowsAutomatically: true,
                supportMultipleWindows: true,
                supportZoom: true,
                builtInZoomControls: true,
                displayZoomControls: false,
                allowFileAccess: true,
                mediaPlaybackRequiresUserGesture: true,
                applicationNameForUserAgent: 'VelixaLIMSApp/1.0',
                transparentBackground: false,
              ),
              onWebViewCreated: (c) { _web = c; _addBridge(c); },
              shouldOverrideUrlLoading: (c, action) async {
                final uri = action.request.url;
                if (uri == null) return NavigationActionPolicy.ALLOW;
                if (_isReportPdf(uri)) { _downloadAndShare(uri); return NavigationActionPolicy.CANCEL; }
                if (await _openOutside(uri)) return NavigationActionPolicy.CANCEL;
                return NavigationActionPolicy.ALLOW;
              },
              // target="_blank" links (Download PDF, report links ...).
              onCreateWindow: (c, req) async {
                final uri = req.request.url;
                if (uri == null) return false;
                if (_isReportPdf(uri)) { _downloadAndShare(uri); return false; }
                if (!await _openOutside(uri)) await c.loadUrl(urlRequest: URLRequest(url: uri));
                return false;
              },
              onProgressChanged: (c, p) { setState(() => _progress = p / 100); if (p == 100) _pull.endRefreshing(); },
              onLoadStop: (c, url) { _pull.endRefreshing(); if (_offline) setState(() => _offline = false); },
              onReceivedError: (c, req, err) {
                if (req.isForMainFrame ?? false) setState(() => _offline = true);
                _pull.endRefreshing();
              },
              onPermissionRequest: (c, req) async => PermissionResponse(resources: req.resources, action: PermissionResponseAction.GRANT),
            ),
            if (_progress < 1) LinearProgressIndicator(value: _progress, minHeight: 3, color: kBrand, backgroundColor: Colors.transparent),
            if (_offline) _OfflineView(onRetry: () { setState(() => _offline = false); _web?.reload(); }),
          ]),
        ),
      ),
    );
  }
}

class _OfflineView extends StatelessWidget {
  const _OfflineView({required this.onRetry});
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Container(
      color: Colors.white,
      padding: const EdgeInsets.all(28),
      child: Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.wifi_off_rounded, size: 64, color: kBrand),
          const SizedBox(height: 16),
          const Text('No connection', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          const Text('Check the internet connection and try again.', textAlign: TextAlign.center, style: TextStyle(color: Colors.black54)),
          const SizedBox(height: 20),
          FilledButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh), label: const Text('Retry')),
        ]),
      ),
    );
  }
}

/// Full-screen camera barcode scanner - returns the first code it reads.
class ScannerPage extends StatefulWidget {
  const ScannerPage({super.key});

  @override
  State<ScannerPage> createState() => _ScannerPageState();
}

class _ScannerPageState extends State<ScannerPage> {
  final MobileScannerController _cam = MobileScannerController(detectionSpeed: DetectionSpeed.noDuplicates);
  bool _done = false;

  @override
  void dispose() {
    _cam.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: kBrand,
        foregroundColor: Colors.white,
        title: const Text('Scan barcode'),
        actions: [IconButton(icon: const Icon(Icons.flash_on), onPressed: () => _cam.toggleTorch())],
      ),
      body: Stack(alignment: Alignment.center, children: [
        MobileScanner(
          controller: _cam,
          onDetect: (capture) {
            final code = capture.barcodes.map((b) => b.rawValue).whereType<String>().firstWhere((v) => v.trim().isNotEmpty, orElse: () => '');
            if (code.isEmpty || _done) return;
            _done = true;
            HapticFeedback.mediumImpact();
            Navigator.of(context).pop(code.trim());
          },
        ),
        Container(
          width: 280,
          height: 150,
          decoration: BoxDecoration(border: Border.all(color: Colors.white, width: 3), borderRadius: BorderRadius.circular(12)),
        ),
        const Positioned(bottom: 40, child: Text('Point the camera at the sample barcode', style: TextStyle(color: Colors.white, fontSize: 15))),
      ]),
    );
  }
}
