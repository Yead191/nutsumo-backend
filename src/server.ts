import mongoose from 'mongoose';
import app from './app';
import config from './config';
import { errorLogger, logger } from './shared/logger';
import colors from 'colors';
import { socketHelper } from './helpers/socketHelper';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { redisClient } from './config/redis';
import { seedSuperAdmin } from './DB/seedAdmin';
import { removeVatFromOpenBookings } from './DB/removeVat';
import { setupCluster } from './config/cluster/node.cluster';
import cluster from 'cluster';
import { loadConsumer } from './tools/kafka/kafka-consumers';
import { ReferralRewardServices } from './app/modules/referral/referralReward.service';
import { RecurringServices } from './app/modules/recurring/recurring.service';
import { ReferralServices } from './app/modules/referral/referral.service';
// import { setupSecurity } from "./app/modules/cluster/setup.security";

//uncaught exception
// process.on('uncaughtException', error => {
//     errorLogger.error('uncaughtException Detected', error);
//     process.exit(1);
// });

if (cluster.isPrimary) {
  process.on('uncaughtException', error => {
    errorLogger.error('Master uncaughtException Detected', error);
    process.exit(1);
  });

  process.on('unhandledRejection', error => {
    errorLogger.error('Master unhandledRejection Detected', error);
    process.exit(1);
  });
}

// Main function - only runs in worker processes
export async function main() {
  try {
    // Connect to database
    await mongoose.connect(config.database_url as string);
    logger.info(colors.green('🚀 Database connected successfully'));

    // Seed super admin
    await seedSuperAdmin();
    await removeVatFromOpenBookings();
    loadConsumer(); // if you  yse kafka

    // Start HTTP server
    const port =
      typeof config.port === 'number' ? config.port : Number(config.port);
    const server = app.listen(port, config.ip_address as string, () => {
      logger.info(
        colors.bold.italic.bgGreen(
          `♻️ Worker ${process.pid} listening on ${config.ip_address}:${config.port}`,
        ),
      );
    });

    // Setup Socket.IO
    const io = new Server(server, {
      pingTimeout: 60000,
      cors: {
        origin: '*',
      },
    });

    // Redis adapter: the app runs one process per CPU (cluster), so events
    // emitted on one worker must reach sockets connected to the others.
    io.adapter(createAdapter(redisClient.duplicate(), redisClient.duplicate()));

    socketHelper.socket(io);

    // Store in global for graceful shutdown
    global.httpServer = server;
    global.socketServer = io;

    // Initialize Kafka consumers
    await loadConsumer();

    // Referral rewards: release matured rewards; add rows for older referrals.
    ReferralRewardServices.startScheduler();
    // Recurring plans: book (and auto-pay) visits due in the next 48 hours.
    RecurringServices.startScheduler();
    if (!cluster.worker || cluster.worker.id === 1) void ReferralServices.backfillLegacyReferrals();

    // Notify master that worker is ready
    if (cluster.worker) {
      process.send?.('ready');
    }

    return server;
  } catch (error) {
    errorLogger.error(colors.red('🤢 Failed to start worker:'), error);
    throw error;
  }
}

// Bootstrap function - runs on startup
async function bootstrap() {
  try {
    // setupSecurity();
    if (config.node_env === 'production') {
      setupCluster();
    } else {
      logger.info('dev mode');

      await main();
    }
  } catch (error) {
    errorLogger.error(colors.red('🤢 Failed to bootstrap application:'), error);
    process.exit(1);
  }
}

// Start the application
bootstrap();
