// Phone (system) notifications without a push service: the app asks the API for
// new notifications when it opens or comes back to the front, and every ~15
// minutes in the background (Android WorkManager), and shows any new unread
// ones in the phone's notification shade. Tapping one opens the app's list.
import 'package:dio/dio.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:workmanager/workmanager.dart';

import 'env.dart';

const _task = 'smeter-notifications';
const _storage = FlutterSecureStorage();
final _plugin = FlutterLocalNotificationsPlugin();

/// Route to open after a notification tap; the router listens to this.
final pendingNotificationRoute = ValueNotifier<String?>(null);

String _listRoute(String role) => switch (role) {
  'tenant' => '/tenant/notifications',
  'fm' => '/fm/notifications',
  _ => '/landlord/notifications',
};

const _channel = AndroidNotificationDetails(
  'smeter_alerts',
  'Meter and payment alerts',
  channelDescription: 'Power, token, payment and meter alerts from smeter',
  importance: Importance.high,
  priority: Priority.high,
  icon: '@mipmap/ic_launcher',
);

Future<void> _init({bool foreground = false}) async {
  await _plugin.initialize(
    settings: const InitializationSettings(
      android: AndroidInitializationSettings('@mipmap/ic_launcher'),
    ),
    onDidReceiveNotificationResponse: foreground
        ? (r) => pendingNotificationRoute.value = r.payload
        : null,
  );
}

/// Call once at launch: set up the plugin, ask for permission and schedule the background check.
Future<void> initSystemNotifications() async {
  try {
    await _init(foreground: true);
    final launch = await _plugin.getNotificationAppLaunchDetails();
    if (launch?.didNotificationLaunchApp ?? false) {
      pendingNotificationRoute.value = launch!.notificationResponse?.payload;
    }
    await _plugin
        .resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin
        >()
        ?.requestNotificationsPermission();
    await Workmanager().initialize(notificationsCallbackDispatcher);
    await Workmanager().registerPeriodicTask(
      _task,
      _task,
      frequency: const Duration(minutes: 15),
      constraints: Constraints(networkType: NetworkType.connected),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.keep,
    );
  } catch (_) {
    /* notifications are a nice-to-have: never block the app */
  }
}

/// Fetch the signed-in user's notifications and show new unread ones.
Future<void> checkForNewNotifications() async {
  final token = await _storage.read(key: 'token');
  final role = await _storage.read(key: 'role');
  if (token == null || role == null) return;
  final path = switch (role) {
    'tenant' => '/v1/tenant/notifications',
    'fm' => '/v1/fm/notifications',
    _ => '/v1/landlord/notifications',
  };
  final res = await Dio(
    BaseOptions(
      baseUrl: Env.apiBaseUrl,
      connectTimeout: const Duration(seconds: 20),
      receiveTimeout: const Duration(seconds: 40),
      headers: {'Authorization': 'Bearer $token'},
    ),
  ).get<Map<String, dynamic>>(path);
  final list = (res.data?['data'] as List? ?? []).whereType<Map>().toList();
  final seenKey = 'notified_until_$role';
  final seen = await _storage.read(key: seenKey);
  final newest = list
      .map((n) => '${n['createdAt'] ?? ''}')
      .fold<String>('', (a, b) => b.compareTo(a) > 0 ? b : a);
  if (newest.isNotEmpty) await _storage.write(key: seenKey, value: newest);
  // First run: remember where we are rather than replaying old notifications.
  if (seen == null) return;
  final fresh = list
      .where(
        (n) =>
            n['read'] == false && '${n['createdAt'] ?? ''}'.compareTo(seen) > 0,
      )
      .toList()
      .reversed
      .take(5);
  for (final n in fresh) {
    final steps = (n['steps'] as List? ?? []).map((s) => '• $s').join('\n');
    final body = [
      n['body'],
      n['details'],
      steps,
    ].where((s) => s != null && '$s'.isNotEmpty).join('\n');
    await _plugin.show(
      id: '${n['id']}'.hashCode & 0x7fffffff,
      title: '${n['title'] ?? 'smeter'}',
      body: '${n['body'] ?? ''}',
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          _channel.channelId,
          _channel.channelName,
          channelDescription: _channel.channelDescription,
          importance: _channel.importance,
          priority: _channel.priority,
          icon: _channel.icon,
          styleInformation: BigTextStyleInformation(body),
        ),
      ),
      payload: _listRoute(role),
    );
  }
}

@pragma('vm:entry-point')
void notificationsCallbackDispatcher() {
  Workmanager().executeTask((task, input) async {
    try {
      WidgetsFlutterBinding.ensureInitialized();
      await _init();
      await checkForNewNotifications();
    } catch (_) {
      /* try again next time */
    }
    return true;
  });
}
