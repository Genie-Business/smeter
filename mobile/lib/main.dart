import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'core/session.dart';
import 'core/system_notifications.dart';
import 'router.dart';
import 'theme/smeter_theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  runApp(const ProviderScope(child: SmeterApp()));
  initSystemNotifications();
}

class SmeterApp extends ConsumerStatefulWidget {
  const SmeterApp({super.key});

  @override
  ConsumerState<SmeterApp> createState() => _SmeterAppState();
}

class _SmeterAppState extends ConsumerState<SmeterApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    pendingNotificationRoute.addListener(_openPending);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    pendingNotificationRoute.removeListener(_openPending);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Back in front: pick up anything new straight away.
    if (state == AppLifecycleState.resumed) {
      checkForNewNotifications().catchError((_) {});
    }
  }

  /// A tapped phone notification: open the list once signed in.
  void _openPending() {
    final route = pendingNotificationRoute.value;
    final s = ref.read(sessionProvider);
    if (route == null || !s.restored || !s.signedIn) return;
    pendingNotificationRoute.value = null;
    ref.read(routerProvider).push(route);
  }

  @override
  Widget build(BuildContext context) {
    // Session restored after a notification launched the app: open it now.
    ref.listen(
      sessionProvider,
      (_, _) =>
          WidgetsBinding.instance.addPostFrameCallback((_) => _openPending()),
    );
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.dark,
      child: MaterialApp.router(
        title: 'smeter',
        debugShowCheckedModeBanner: false,
        theme: SmeterTheme.light(),
        routerConfig: ref.watch(routerProvider),
      ),
    );
  }
}
