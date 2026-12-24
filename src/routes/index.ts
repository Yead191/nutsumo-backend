import express from 'express';
import { AuthRoutes } from '../app/modules/auth/auth.route';
import { UserRoutes } from '../app/modules/user/user.route';

import { NotificationRoutes } from '../app/modules/notification/notification.route';
import { MembershipRoutes } from '../app/modules/membership/membership.route';

import { TransactionRoutes } from '../app/modules/transaction/transaction.route';
import { SubscriptionRoutes } from '../app/modules/subscription/subscription.route';
import { TestimonialRoutes } from '../app/modules/testimonial/testimonial.route';
import { InquiryRoutes } from '../app/modules/inquiry/inquiry.route';
import { DisclaimerRoutes } from '../app/modules/disclaimer/disclaimer.route';
import { FaqRoutes } from '../app/modules/faq/faq.route';
import { BlogRoutes } from '../app/modules/blogs/blog/blog.route';
import { BlogCategoryRoutes } from '../app/modules/blogs/blogcategory/blogcategory.route';
import { LikeRoutes } from '../app/modules/blogs/like/like.route';
import { CommunityRoutes } from '../app/modules/community/community/community.route';
import { CommunityLikeRoutes } from '../app/modules/community/communityLike/communityLike.route';
import { CommunityCommentRoutes } from '../app/modules/community/communityComment/communityComment.route';
import { CommentRoutes } from '../app/modules/blogs/comment/comment.route';
import { CategoryRoutes } from '../app/modules/category/category.route';
import { ServiceRoutes } from '../app/modules/service/service.route';
import { ArtisanServiceRoutes } from '../app/modules/artisanService/artisanService.route';
import { PortfolioRoutes } from '../app/modules/portfolio/portfolio.route';
import { ArtisanProfileRoutes } from '../app/modules/artisanProfile/artisanProfile.route';
import { JobRoutes } from '../app/modules/job/job.route';
import { QuotationRoutes } from '../app/modules/quotation/quotation.route';
import { BookingRoutes } from '../app/modules/booking/booking.route';
import { RecurringRoutes } from '../app/modules/recurring/recurring.route';
import { ReviewRoutes } from '../app/modules/review/review.route';
import { JobAlertRoutes } from '../app/modules/jobAlert/jobAlert.route';
import { WalletRoutes } from '../app/modules/wallet/wallet.route';
import { PaymentRoutes } from '../app/modules/payment/payment.route';
import { ChatRoutes } from '../app/modules/chat/chat.route';
import { ReferralRoutes } from '../app/modules/referral/referral.route';
import { SettingsRoutes } from '../app/modules/settings/settings.route';
import { RewardRoutes } from '../app/modules/reward/reward.route';
import { CallRoutes } from '../app/modules/call/call.route';
import { AssistantRoutes } from '../app/modules/assistant/assistant.route';
import { StaffRoutes } from '../app/modules/staff/staff.route';
import { ContactBlockRoutes } from '../app/modules/contactBlock/contactBlock.route';
const router = express.Router();

const apiRoutes = [
  {
    path: '/payments',
    route: PaymentRoutes,
  },
  {
    path: '/category',
    route: CategoryRoutes,
  },
  {
    path: '/categories',
    route: CategoryRoutes,
  },
  {
    path: '/service-category',
    route: CategoryRoutes,
  },
  {
    path: '/service',
    route: ServiceRoutes,
  },
  {
    path: '/services',
    route: ServiceRoutes,
  },
  {
    path: '/artisan-service',
    route: ArtisanServiceRoutes,
  },
  {
    path: '/artisan-services',
    route: ArtisanServiceRoutes,
  },
  {
    path: '/portfolio',
    route: PortfolioRoutes,
  },
  {
    path: '/artisan-profile',
    route: ArtisanProfileRoutes,
  },
  {
    path: '/artisan-profiles',
    route: ArtisanProfileRoutes,
  },
  {
    path: '/user',
    route: UserRoutes,
  },
  {
    path: '/auth',
    route: AuthRoutes,
  },

  {
    path: '/notification',
    route: NotificationRoutes,
  },
  {
    path: '/membership',
    route: MembershipRoutes,
  },

  {
    path: '/transaction',
    route: TransactionRoutes,
  },
  {
    path: '/subscription',
    route: SubscriptionRoutes,
  },

  {
    path: '/testimonial',
    route: TestimonialRoutes,
  },
  {
    path: '/inquiry',
    route: InquiryRoutes,
  },
  {
    path: '/disclaimer',
    route: DisclaimerRoutes,
  },
  {
    path: '/faq',
    route: FaqRoutes,
  },
  {
    path: '/faqs',
    route: FaqRoutes,
  },

  {
    path: '/blog',
    route: BlogRoutes,
  },
  {
    path: '/blogs',
    route: BlogRoutes,
  },
  {
    path: '/blog-category',
    route: BlogCategoryRoutes,
  },
  {
    path: '/blogcategory',
    route: BlogCategoryRoutes,
  },
  {
    path: '/like',
    route: LikeRoutes,
  },
  {
    path: '/likes',
    route: LikeRoutes,
  },
  {
    path: '/blog-like',
    route: LikeRoutes,
  },
  {
    path: '/comment',
    route: CommentRoutes,
  },
  {
    path: '/comments',
    route: CommentRoutes,
  },
  {
    path: '/blog-comment',
    route: CommentRoutes,
  },

  {
    path: '/community',
    route: CommunityRoutes,
  },
  {
    path: '/community-like',
    route: CommunityLikeRoutes,
  },
  {
    path: '/community/like',
    route: CommunityLikeRoutes,
  },
  {
    path: '/community-comment',
    route: CommunityCommentRoutes,
  },
  {
    path: '/community/comment',
    route: CommunityCommentRoutes,
  },
  {
    path: '/job',
    route: JobRoutes,
  },
  {
    path: '/jobs',
    route: JobRoutes,
  },
  {
    path: '/quotation',
    route: QuotationRoutes,
  },
  {
    path: '/quotations',
    route: QuotationRoutes,
  },
  {
    path: '/booking',
    route: BookingRoutes,
  },
  {
    path: '/bookings',
    route: BookingRoutes,
  },
  {
    path: '/recurring',
    route: RecurringRoutes,
  },
  {
    path: '/job-alert',
    route: JobAlertRoutes,
  },
  {
    path: '/wallet',
    route: WalletRoutes,
  },
  {
    path: '/review',
    route: ReviewRoutes,
  },
  {
    path: '/reviews',
    route: ReviewRoutes,
  },
  {
    path: '/chat',
    route: ChatRoutes,
  },
  {
    path: '/assistant',
    route: AssistantRoutes,
  },
  {
    path: '/staff',
    route: StaffRoutes,
  },
  {
    path: '/contact-blocks',
    route: ContactBlockRoutes,
  },
  {
    path: '/referral',
    route: ReferralRoutes,
  },
  {
    path: '/settings',
    route: SettingsRoutes,
  },
  {
    path: '/rewards',
    route: RewardRoutes,
  },
  {
    path: '/call',
    route: CallRoutes,
  },
];

apiRoutes.forEach(route => router.use(route.path, route.route));

export default router;
