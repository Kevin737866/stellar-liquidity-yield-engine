use soroban_sdk::{
    contract, contractimpl, contracttype, token::TokenClient, vec, Address, Env, Map, Symbol, Vec,
};

/// Maximum path length for multi-hop swaps
const MAX_PATH_LENGTH: u32 = 3;

/// Maximum permitted slippage tolerance in basis points (1% = 100 bps).
///
/// The router's existing default and the reward distributor's fixed tolerance
/// are both 100 bps. Keeping the configurable value at or below that limit
/// ensures a quote always retains at least 99% of its expected output.
const MAX_SLIPPAGE_BPS: u32 = 100;

/// Default slippage tolerance in basis points (1%).
const DEFAULT_MAX_SLIPPAGE_BPS: u32 = MAX_SLIPPAGE_BPS;

/// Treasury fee in basis points (0.25%)
const PROTOCOL_TREASURY_FEE_BPS: u32 = 25;

/// Basis points divisor
const BPS_DIVISOR: i128 = 10000;

/// Swap path entry
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapPath {
    pub tokens: Vec<Address>,   // Path: [input, intermediate..., output]
    pub pools: Vec<Address>,    // Corresponding pools
    pub expected_output: i128,  // Expected output amount
    pub price_impact_bps: i128, // Price impact in basis points
}

/// Pool information
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PoolInfo {
    pub pool_address: Address,
    pub token_a: Address,
    pub token_b: Address,
    pub reserve_a: i128,
    pub reserve_b: i128,
    pub fee_bps: u32,         // Trading fee in basis points
    pub is_stable_swap: bool, // Stable swap pool (lower slippage)
}

impl PoolInfo {
    /// Calculate depth score for pool selection
    /// Higher score indicates better liquidity depth
    /// Uses geometric mean of reserves to account for balanced liquidity
    pub fn depth_score(&self) -> i128 {
        // Use geometric mean: sqrt(reserve_a * reserve_b)
        // This favors pools with balanced liquidity over skewed reserves
        if self.reserve_a <= 0 || self.reserve_b <= 0 || self.fee_bps >= 10_000 {
            return 0;
        }
        // Unsupported magnitudes are excluded rather than overflowing while
        // ranking candidates. See docs/ROUTER_FUZZING.md for numeric limits.
        let Some(product) = self.reserve_a.checked_mul(self.reserve_b) else {
            return 0;
        };

        // Integer square root approximation
        Self::isqrt(product)
    }

    /// Integer square root using binary search
    fn isqrt(n: i128) -> i128 {
        if n <= 1 {
            return n;
        }

        let mut low = 1i128;
        let mut high = n;
        let mut result = 1i128;

        while low <= high {
            let mid = low + (high - low) / 2;
            if mid <= n / mid {
                result = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }

        result
    }

    /// Get total liquidity (sum of reserves)
    pub fn total_liquidity(&self) -> i128 {
        self.reserve_a.saturating_add(self.reserve_b)
    }

    /// Check if pool has sufficient liquidity for a given amount
    /// Returns true if reserves are at least 10x the input amount
    pub fn has_sufficient_liquidity(&self, input_amount: i128) -> bool {
        let min_reserve = self.reserve_a.min(self.reserve_b);
        input_amount > 0 && min_reserve / 10 >= input_amount
    }
}

/// Swap quote result
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapQuote {
    pub path: SwapPath,
    pub input_amount: i128,
    pub minimum_output: i128,
    pub expected_output: i128,
    pub price_impact_bps: i128,
    /// Protocol treasury fee taken from `expected_output` (0.25%), in output units.
    pub protocol_fee: i128,
    /// Basis points retained by the pools on this route.
    pub pool_fee_bps: u32,
    /// Basis points charged by the protocol treasury.
    pub protocol_fee_bps: u32,
    /// Effective fee of the whole route, compounded across every pool hop and
    /// the protocol fee. This is the number a consumer should compare against
    /// other routes and venues.
    pub total_fee_bps: u32,
    pub route_type: RouteType, // Direct, XLM_HOP, or MULTI_HOP
}

/// Fee charged on one hop of a route.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteFeeLeg {
    pub pool: Address,
    pub token_in: Address,
    pub token_out: Address,
    /// Trading fee configured on the pool, in basis points.
    pub pool_fee_bps: u32,
    /// Amount entering this hop.
    pub input_amount: i128,
    /// Portion of `input_amount` retained by the pool, in `token_in` units.
    pub pool_fee: i128,
    /// Amount leaving this hop after the pool fee.
    pub output_amount: i128,
}

/// Effective fees applicable to a swap route.
///
/// Returned by [`SwapRouter::get_route_fees`] so consumers and keepers can see
/// what a route actually costs, per hop and in aggregate, without replaying the
/// router's math off-chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouteFeeQuote {
    pub path: Vec<Address>,
    pub pools: Vec<Address>,
    pub route_type: RouteType,
    pub input_amount: i128,
    /// Gross route output, before the protocol treasury fee.
    pub expected_output: i128,
    /// Per-hop fee breakdown, in execution order.
    pub legs: Vec<RouteFeeLeg>,
    /// Effective pool fee of the route in basis points, compounded across hops.
    pub pool_fee_bps: u32,
    /// Protocol treasury fee in basis points.
    pub protocol_fee_bps: u32,
    /// Protocol treasury fee in output units (0.25% of `expected_output`).
    pub protocol_fee: i128,
    /// Output lost to pool fees, in output units. Measured against the same
    /// route priced with zero pool fees, so it includes the compounded effect of
    /// every hop.
    pub pool_fee_in_output: i128,
    /// `pool_fee_in_output + protocol_fee`.
    pub total_fee_in_output: i128,
    /// Effective total fee of the route in basis points, compounded across the
    /// pool hops and the protocol fee.
    pub total_fee_bps: u32,
}

/// Route types for analytics
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RouteType {
    Direct,   // Direct pool swap
    XLMHop,   // Through XLM
    MultiHop, // Multi-pool path
}

/// Completed swap record
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SwapRecord {
    pub swap_id: u64,
    pub user: Address,
    pub input_token: Address,
    pub output_token: Address,
    pub input_amount: i128,
    pub output_amount: i128,
    pub path: Vec<Address>,
    pub protocol_fee: i128,
    pub timestamp: u64,
    pub success: bool,
}

/// A failed swap queued for retry
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingSwap {
    pub swap_id: u64,
    pub user: Address,
    pub input_token: Address,
    pub output_token: Address,
    pub input_amount: i128,
    pub min_output: i128,
    pub retry_count: u32,
    pub max_retries: u32,
    pub timestamp: u64,
}

/// Swap router error types
#[soroban_sdk::contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SwapError {
    InsufficientBalance = 1,
    InsufficientOutput = 2,
    SlippageExceeded = 3,
    InvalidPath = 4,
    NoPoolFound = 5,
    PoolInsufficientLiquidity = 6,
    InvalidSlippage = 7,
    TransferFailed = 8,
    Unauthorized = 9,
    InvalidToken = 10,
    PoolExists = 11,
    PoolNotFound = 12,
}

/// SwapRouter contract for Stellar DEX integration
#[contract]
pub struct SwapRouter;

#[contractimpl]
impl SwapRouter {
    /// Initialize the swap router
    pub fn initialize(
        env: Env,
        admin: Address,
        treasury: Address,
        xlm_token: Address, // Wrapped XLM address
    ) {
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "admin"), &admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "treasury"), &treasury);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "xlm_token"), &xlm_token);
        env.storage().instance().set(
            &Symbol::new(&env, "default_slippage"),
            &DEFAULT_MAX_SLIPPAGE_BPS,
        );

        // Initialize swap counter
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "next_swap_id"), &1u64);

        // Initialize empty pools map
        let pools: Map<Address, PoolInfo> = Map::new(&env);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pools"), &pools);

        // Initialize oracle pause state to false
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "oracle_paused"), &false);
    }

    // ==================== Pool Management ====================

    /// Add a new pool (admin only).
    ///
    /// # Duplicate-pair policy
    /// Multiple distinct `pool_address` entries for the same `(token_a, token_b)` pair
    /// (in either token order) are **explicitly allowed**. The router performs depth-aware
    /// routing across competing pools for the same pair—such as pools with different fee
    /// tiers, liquidity depths, or curve types (constant-product vs. stable-swap)—so
    /// restricting a pair to a single pool would break multi-pool routing and quote
    /// optimization.
    ///
    /// Re-registering an already-registered `pool_address` is rejected with
    /// [`SwapError::PoolExists`].
    pub fn add_pool(
        env: Env,
        admin: Address,
        pool_address: Address,
        token_a: Address,
        token_b: Address,
        fee_bps: u32,
        is_stable_swap: bool,
    ) {
        Self::require_admin(&env, admin);

        let mut pools = Self::get_pools(&env);
        require!(
            !pools.contains_key(pool_address.clone()),
            SwapError::PoolExists
        );

        let pool = PoolInfo {
            pool_address: pool_address.clone(),
            token_a: token_a.clone(),
            token_b: token_b.clone(),
            reserve_a: 0,
            reserve_b: 0,
            fee_bps,
            is_stable_swap,
        };

        pools.set(pool_address.clone(), pool);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pools"), &pools);

        env.events().publish(
            ("pool_added",),
            (&pool_address, &token_a, &token_b, fee_bps),
        );
    }

    /// Update pool reserves (can be called by authorized oracle)
    pub fn update_pool_reserves(
        env: Env,
        pool_address: Address,
        reserve_a: i128,
        reserve_b: i128,
    ) -> Result<(), SwapError> {
        Self::require_oracle_not_paused(&env);

        let mut pools = Self::get_pools(&env);

        if let Some(mut pool) = pools.get(pool_address.clone()) {
            pool.reserve_a = reserve_a;
            pool.reserve_b = reserve_b;
            pools.set(pool_address, pool);
            env.storage()
                .instance()
                .set(&Symbol::new(&env, "pools"), &pools);
            Ok(())
        } else {
            Err(SwapError::NoPoolFound)
        }
    }

    /// Remove a pool (admin only)
    pub fn remove_pool(env: Env, admin: Address, pool_address: Address) {
        Self::require_admin(&env, admin);

        let mut pools = Self::get_pools(&env);
        require!(
            pools.contains_key(pool_address.clone()),
            SwapError::PoolNotFound
        );
        pools.remove(pool_address);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "pools"), &pools);
    }

    // ==================== Quote Functions ====================

    /// Get quote for a swap - calculates best path
    pub fn get_quote(
        env: Env,
        input_token: Address,
        output_token: Address,
        input_amount: i128,
        max_slippage_bps: Option<u32>,
    ) -> SwapQuote {
        require!(
            input_amount > 0 && input_token != output_token,
            SwapError::InvalidPath
        );

        // An explicit caller tolerance wins, then the pair's override, then
        // the global default (Issue #248).
        let slippage = max_slippage_bps.unwrap_or_else(|| {
            Self::get_effective_slippage(env.clone(), input_token.clone(), output_token.clone())
        });
        Self::require_valid_slippage(slippage);

        // Find best path
        let (mut path, route_type) =
            Self::find_best_path(&env, &input_token, &output_token, input_amount);
        // find_best_path falls back to a pool-less path when no route exists;
        // tokens.len() is always >= 2 even in that case, so check pools instead.
        require!(!path.pools.is_empty(), SwapError::NoPoolFound);

        // Calculate output and the route's real price impact from reserves.
        let (expected_output, price_impact_bps) =
            Self::calculate_output_and_price_impact(&env, &path, input_amount);
        path.price_impact_bps = price_impact_bps;
        path.expected_output = expected_output;

        // Calculate minimum output with slippage protection
        let minimum_output = Self::calculate_minimum_output(expected_output, slippage);

        // Calculate protocol fee (0.25% of output)
        let protocol_fee = Self::scale_bps(expected_output, PROTOCOL_TREASURY_FEE_BPS);
        let pool_fee_bps = Self::pool_fee_bps_for_path(&env, &path.pools);

        SwapQuote {
            path,
            input_amount,
            minimum_output,
            expected_output,
            price_impact_bps,
            protocol_fee,
            pool_fee_bps,
            protocol_fee_bps: PROTOCOL_TREASURY_FEE_BPS,
            total_fee_bps: Self::total_fee_bps(pool_fee_bps),
            route_type,
        }
    }

    /// Get the effective fees of the best route for a swap.
    ///
    /// This is the detailed companion to [`SwapRouter::get_quote`]: it reports
    /// the fee charged on every hop plus the compounded route-level rate, so a
    /// consumer can see what a route costs before quoting or executing it.
    ///
    /// Returns `NoPoolFound` when no pool can serve the pair, so keepers can
    /// probe a route without panicking.
    pub fn get_route_fees(
        env: Env,
        input_token: Address,
        output_token: Address,
        input_amount: i128,
    ) -> Result<RouteFeeQuote, SwapError> {
        if input_amount <= 0 || input_token == output_token {
            return Err(SwapError::InvalidPath);
        }

        let (path, route_type) =
            Self::find_best_path(&env, &input_token, &output_token, input_amount);
        if path.pools.is_empty() {
            return Err(SwapError::NoPoolFound);
        }

        Self::build_route_fee_quote(&env, &path, route_type, input_amount)
            .ok_or(SwapError::NoPoolFound)
    }

    /// Get quote for direct swap only (no routing)
    pub fn get_direct_quote(
        env: Env,
        input_token: Address,
        output_token: Address,
        input_amount: i128,
    ) -> Option<SwapQuote> {
        if input_amount <= 0 || input_token == output_token {
            return None;
        }
        let pool = Self::find_direct_path(&env, &input_token, &output_token, input_amount)?;
        let (expected_output, price_impact) =
            Self::calculate_direct_swap(&pool, &input_token, input_amount);
        let minimum_output = Self::calculate_minimum_output(
            expected_output,
            Self::get_effective_slippage(env.clone(), input_token.clone(), output_token.clone()),
        );
        let pool_fee_bps = pool.fee_bps;
        Some(SwapQuote {
            path: SwapPath {
                tokens: vec![&env, input_token, output_token],
                pools: vec![&env, pool.pool_address],
                expected_output,
                price_impact_bps: price_impact,
            },
            input_amount,
            minimum_output,
            expected_output,
            price_impact_bps: price_impact,
            protocol_fee: Self::scale_bps(expected_output, PROTOCOL_TREASURY_FEE_BPS),
            pool_fee_bps,
            protocol_fee_bps: PROTOCOL_TREASURY_FEE_BPS,
            total_fee_bps: Self::total_fee_bps(pool_fee_bps),
            route_type: RouteType::Direct,
        })
    }

    // ==================== Swap Execution ====================

    /// Execute a swap
    pub fn swap(
        env: Env,
        user: Address,
        input_token: Address,
        output_token: Address,
        input_amount: i128,
        min_output: i128,
        path: Vec<Address>,
        recipient: Option<Address>,
    ) -> i128 {
        require!(input_amount > 0, SwapError::InvalidPath);
        // Swapping a token for itself only burns fees; reject it before any
        // transfer, as the quote functions already do.
        require!(input_token != output_token, SwapError::InvalidPath);
        require!(min_output > 0, SwapError::InvalidSlippage);
        require!(path.len() >= 2, SwapError::InvalidPath);
        // The route must run from the input token to the output token with no
        // hop from a token to itself; otherwise a circular route such as
        // [A, B, A] would still be a self-swap.
        require!(
            path.first() == Some(input_token.clone()) && path.last() == Some(output_token.clone()),
            SwapError::InvalidPath
        );
        for i in 0..(path.len() - 1) {
            require!(path.get(i) != path.get(i + 1), SwapError::InvalidPath);
        }

        let treasury = Self::get_treasury(&env);
        let recipient = recipient.unwrap_or(user.clone());

        // Calculate output
        let expected_output = Self::calculate_path_output(&env, &path, input_amount);

        // Verify minimum output (slippage protection)
        require!(expected_output >= min_output, SwapError::SlippageExceeded);

        // Transfer input tokens from user
        let input_token_client = TokenClient::new(&env, &input_token);
        input_token_client.transfer(&user, &env.current_contract_address(), &input_amount);

        // Calculate protocol fee
        let protocol_fee = Self::scale_bps(expected_output, PROTOCOL_TREASURY_FEE_BPS);
        let net_output = expected_output - protocol_fee;

        // Execute swaps along the path
        let mut amount = input_amount;
        for i in 0..(path.len() - 1) {
            let from = path.get(i).unwrap();
            let to = path.get(i + 1).unwrap();

            amount = Self::execute_pool_swap(
                &env, &from, &to, amount, false, // is_reverse - will be calculated
            );
        }

        // Transfer output tokens
        let output_token_client = TokenClient::new(&env, &output_token);
        output_token_client.transfer(&env.current_contract_address(), &recipient, &net_output);

        // Transfer protocol fee to treasury
        if protocol_fee > 0 {
            output_token_client.transfer(&env.current_contract_address(), &treasury, &protocol_fee);
        }

        // Record swap
        let swap_id = Self::record_swap(
            &env,
            &user,
            &input_token,
            &output_token,
            input_amount,
            net_output,
            &path,
            protocol_fee,
            true,
        );

        env.events().publish(
            ("swap_completed",),
            (
                swap_id,
                &user,
                &input_token,
                &output_token,
                input_amount,
                net_output,
            ),
        );

        net_output
    }

    /// Swap with retry queue for failed swaps
    pub fn swap_with_retry(
        env: Env,
        user: Address,
        input_token: Address,
        output_token: Address,
        input_amount: i128,
        min_output: i128,
        max_retries: u32,
    ) -> Result<i128, SwapError> {
        // A self-swap can never succeed, so it must not be queued for retry.
        if input_token == output_token {
            return Err(SwapError::InvalidPath);
        }

        // Try immediate swap
        match Self::try_swap(
            &env,
            &user,
            &input_token,
            &output_token,
            input_amount,
            min_output,
        ) {
            Ok(output) => Ok(output),
            Err(_) => {
                // Queue for retry
                Self::queue_swap_for_retry(
                    &env,
                    &user,
                    &input_token,
                    &output_token,
                    input_amount,
                    min_output,
                    max_retries,
                );
                Err(SwapError::TransferFailed)
            }
        }
    }

    // ==================== Query Functions ====================

    /// Get all pools
    pub fn get_all_pools(env: Env) -> Vec<PoolInfo> {
        let pools = Self::get_pools(&env);
        pools.values()
    }

    /// Get pools for a specific token
    pub fn get_token_pools(env: Env, token: Address) -> Vec<PoolInfo> {
        let pools = Self::get_pools(&env);
        let mut result: Vec<PoolInfo> = Vec::new(&env);

        for (_, pool) in pools.iter() {
            if pool.token_a == token || pool.token_b == token {
                result.push_back(pool);
            }
        }

        result
    }

    /// Get pool by address
    pub fn get_pool(env: Env, pool_address: Address) -> Option<PoolInfo> {
        let pools = Self::get_pools(&env);
        pools.get(pool_address.clone())
    }

    /// Get swap history for a user
    pub fn get_user_swaps(env: Env, user: Address, limit: u32) -> Vec<SwapRecord> {
        // In production, query indexed events
        // For now, return empty - history stored in events
        let _ = (user, limit);
        let records: Vec<SwapRecord> = Vec::new(&env);
        records
    }

    /// Get protocol statistics
    pub fn get_protocol_stats(env: Env) -> (u64, i128, i128) {
        let total_swaps: u64 = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "total_swaps"))
            .unwrap_or(0);
        let total_volume: i128 = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "total_volume"))
            .unwrap_or(0);
        let total_fees: i128 = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "total_fees"))
            .unwrap_or(0);

        (total_swaps, total_volume, total_fees)
    }

    // ==================== Admin Functions ====================

    /// Update default slippage (admin only)
    pub fn update_default_slippage(env: Env, admin: Address, new_slippage_bps: u32) {
        Self::require_admin(&env, admin);
        Self::require_valid_slippage(new_slippage_bps);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "default_slippage"), &new_slippage_bps);
    }

    /// Return the configured default slippage tolerance in basis points.
    pub fn get_default_slippage(env: Env) -> u32 {
        let slippage = env
            .storage()
            .instance()
            .get(&Symbol::new(&env, "default_slippage"))
            .unwrap_or(DEFAULT_MAX_SLIPPAGE_BPS);
        // Do not let a legacy or corrupted persisted value silently weaken
        // protection when it is consumed by a quote.
        Self::require_valid_slippage(slippage);
        slippage
    }

    /// Set a default slippage tolerance for one token pair (admin only).
    ///
    /// The override applies to quotes in both directions (`a -> b` and
    /// `b -> a`) and takes precedence over the global default, but not over a
    /// tolerance passed explicitly to [`SwapRouter::get_quote`]. It is bounded
    /// by the same `MAX_SLIPPAGE_BPS` ceiling as the global default.
    pub fn set_pair_slippage(
        env: Env,
        admin: Address,
        token_a: Address,
        token_b: Address,
        slippage_bps: u32,
    ) {
        Self::require_admin(&env, admin);
        require!(token_a != token_b, SwapError::InvalidToken);
        Self::require_valid_slippage(slippage_bps);

        let key = Self::pair_slippage_key(&env, &token_a, &token_b);
        env.storage().instance().set(&key, &slippage_bps);

        env.events().publish(
            (Symbol::new(&env, "pair_slippage_set"),),
            (key.1, key.2, slippage_bps),
        );
    }

    /// Remove a pair's slippage override so it falls back to the global
    /// default (admin only). Removing a pair with no override is a no-op.
    pub fn remove_pair_slippage(env: Env, admin: Address, token_a: Address, token_b: Address) {
        Self::require_admin(&env, admin);

        let key = Self::pair_slippage_key(&env, &token_a, &token_b);
        if env.storage().instance().has(&key) {
            env.storage().instance().remove(&key);
            env.events().publish(
                (Symbol::new(&env, "pair_slippage_removed"),),
                (key.1, key.2),
            );
        }
    }

    /// The slippage override configured for a pair, if any. Order-insensitive.
    pub fn get_pair_slippage(env: Env, token_a: Address, token_b: Address) -> Option<u32> {
        let key = Self::pair_slippage_key(&env, &token_a, &token_b);
        let slippage: Option<u32> = env.storage().instance().get(&key);
        if let Some(value) = slippage {
            Self::require_valid_slippage(value);
        }
        slippage
    }

    /// Slippage tolerance a quote for this pair uses when the caller does not
    /// pass one: the pair override if set, otherwise the global default.
    pub fn get_effective_slippage(env: Env, token_a: Address, token_b: Address) -> u32 {
        Self::get_pair_slippage(env.clone(), token_a, token_b)
            .unwrap_or_else(|| Self::get_default_slippage(env))
    }

    /// Update treasury address (admin only)
    pub fn update_treasury(env: Env, admin: Address, new_treasury: Address) {
        Self::require_admin(&env, admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "treasury"), &new_treasury);
    }

    /// Pause swap router (admin only)
    pub fn pause(env: Env, admin: Address) {
        Self::require_admin(&env, admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &true);
    }

    /// Unpause swap router (admin only)
    pub fn unpause(env: Env, admin: Address) {
        Self::require_admin(&env, admin);
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "paused"), &false);
    }

    /// Pause oracle ingestion (admin only)
    pub fn pause_oracle(env: Env, admin: Address) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "oracle_paused"), &true);
        env.events()
            .publish((Symbol::new(&env, "oracle_paused"),), (admin,));
    }

    /// Unpause oracle ingestion (admin only)
    pub fn unpause_oracle(env: Env, admin: Address) {
        Self::require_admin(&env, admin.clone());
        env.storage()
            .instance()
            .set(&Symbol::new(&env, "oracle_paused"), &false);
        env.events()
            .publish((Symbol::new(&env, "oracle_unpaused"),), (admin,));
    }

    /// Check if oracle ingestion is paused
    pub fn is_oracle_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "oracle_paused"))
            .unwrap_or(false)
    }

    /// Retry failed swaps (admin only)
    pub fn retry_failed_swaps(env: Env, admin: Address) -> u32 {
        Self::require_admin(&env, admin);

        let key = Symbol::new(&env, "pending_swap");
        let pending: Map<u64, PendingSwap> =
            env.storage().instance().get(&key).unwrap_or(Map::new(&env));

        let mut remaining: Map<u64, PendingSwap> = Map::new(&env);
        let mut retried = 0u32;

        for (swap_id, mut pending_swap) in pending.iter() {
            match Self::try_swap(
                &env,
                &pending_swap.user,
                &pending_swap.input_token,
                &pending_swap.output_token,
                pending_swap.input_amount,
                pending_swap.min_output,
            ) {
                Ok(_) => {
                    retried += 1;
                    env.events()
                        .publish(("swap_retry_succeeded",), (swap_id, &pending_swap.user));
                }
                Err(_) => {
                    pending_swap.retry_count += 1;
                    if pending_swap.retry_count < pending_swap.max_retries {
                        remaining.set(swap_id, pending_swap);
                    } else {
                        env.events()
                            .publish(("swap_retry_abandoned",), (swap_id, &pending_swap.user));
                    }
                }
            }
        }

        env.storage().instance().set(&key, &remaining);
        retried
    }

    // ==================== Internal Helpers ====================

    fn require_admin(env: &Env, caller: Address) {
        let admin = Self::get_admin(env.clone());
        require!(caller == admin, SwapError::Unauthorized);
    }

    fn require_valid_slippage(slippage_bps: u32) {
        require!(slippage_bps <= MAX_SLIPPAGE_BPS, SwapError::InvalidSlippage);
    }

    /// Storage key for a pair's slippage override. The two tokens are ordered
    /// so that `(a, b)` and `(b, a)` share one entry.
    fn pair_slippage_key(
        env: &Env,
        token_a: &Address,
        token_b: &Address,
    ) -> (Symbol, Address, Address) {
        let (first, second) = if token_a <= token_b {
            (token_a.clone(), token_b.clone())
        } else {
            (token_b.clone(), token_a.clone())
        };
        (Symbol::new(env, "pair_slip"), first, second)
    }

    fn require_not_paused(env: &Env) {
        let paused = env
            .storage()
            .instance()
            .get::<_, bool>(&Symbol::new(env, "paused"))
            .unwrap_or(false);
        require!(!paused, SwapError::Unauthorized);
    }

    fn require_oracle_not_paused(env: &Env) {
        let oracle_paused = env
            .storage()
            .instance()
            .get::<_, bool>(&Symbol::new(env, "oracle_paused"))
            .unwrap_or(false);
        require!(!oracle_paused, SwapError::Unauthorized);
    }

    fn get_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(&env, "admin"))
            .unwrap_or_else(|| panic!("admin not configured"))
    }

    fn get_treasury(env: &Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "treasury"))
            .unwrap_or_else(|| panic!("treasury not configured"))
    }

    fn get_xlm_token(env: &Env) -> Address {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "xlm_token"))
            .unwrap()
    }

    fn get_pools(env: &Env) -> Map<Address, PoolInfo> {
        env.storage()
            .instance()
            .get(&Symbol::new(env, "pools"))
            .unwrap_or(Map::new(env))
    }

    /// Find the best path for a swap
    fn find_best_path(
        env: &Env,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
    ) -> (SwapPath, RouteType) {
        let xlm = Self::get_xlm_token(env);

        // Try direct path first
        if let Some(direct_path) =
            Self::find_direct_path(env, input_token, output_token, input_amount)
        {
            let (output_amount, price_impact_bps) =
                Self::calculate_direct_swap(&direct_path, input_token, input_amount);
            if output_amount > 0 {
                let pools = vec![env, direct_path.pool_address.clone()];
                return (
                    SwapPath {
                        tokens: vec![env, input_token.clone(), output_token.clone()],
                        pools,
                        expected_output: output_amount,
                        price_impact_bps,
                    },
                    RouteType::Direct,
                );
            }
        }

        // Try XLM hop path: input -> XLM -> output
        if *input_token != xlm && *output_token != xlm {
            if let Some(xlm_path) =
                Self::find_xlm_hop_path(env, input_token, output_token, input_amount)
            {
                return (xlm_path, RouteType::XLMHop);
            }
        }

        // Try multi-hop paths
        if let Some(multi_path) =
            Self::find_multi_hop_path(env, input_token, output_token, input_amount)
        {
            return (multi_path, RouteType::MultiHop);
        }

        // No path found - return direct with zero output
        (
            SwapPath {
                tokens: vec![env, input_token.clone(), output_token.clone()],
                pools: Vec::new(env),
                expected_output: 0,
                price_impact_bps: 0,
            },
            RouteType::Direct,
        )
    }

    /// Find direct pool path with depth-aware selection
    /// Returns the pool with the highest depth score for the token pair
    fn find_direct_path(
        env: &Env,
        token_a: &Address,
        token_b: &Address,
        input_amount: i128,
    ) -> Option<PoolInfo> {
        let pools = Self::get_pools(env);
        let mut best_pool: Option<PoolInfo> = None;
        let mut best_depth_score: i128 = 0;

        for (_, pool) in pools.iter() {
            if (pool.token_a == *token_a && pool.token_b == *token_b)
                || (pool.token_a == *token_b && pool.token_b == *token_a)
            {
                let depth_score = pool.depth_score();
                if depth_score > best_depth_score
                    && Self::calculate_direct_swap_output_for_pool(&pool, token_a, input_amount)
                        .is_some_and(|output| output > 0)
                {
                    best_depth_score = depth_score;
                    best_pool = Some(pool);
                }
            }
        }

        best_pool
    }

    /// Find path through XLM with depth-aware selection
    /// Selects pools with highest depth scores for both legs
    fn find_xlm_hop_path(
        env: &Env,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
    ) -> Option<SwapPath> {
        let xlm = Self::get_xlm_token(env);

        // Find input -> XLM pool (already depth-aware via find_direct_path)
        let input_pool = Self::find_direct_path(env, input_token, &xlm, input_amount)?;

        // Calculate output through both pools
        let first_output =
            Self::calculate_direct_swap_output_for_pool(&input_pool, input_token, input_amount)?;

        let output_pool = Self::find_direct_path(env, &xlm, output_token, first_output)?;
        let final_output =
            Self::calculate_direct_swap_output_for_pool(&output_pool, &xlm, first_output)?;

        let mut path = SwapPath {
            tokens: vec![env, input_token.clone(), xlm.clone(), output_token.clone()],
            pools: vec![
                env,
                input_pool.pool_address.clone(),
                output_pool.pool_address.clone(),
            ],
            expected_output: final_output,
            price_impact_bps: 0,
        };
        path.price_impact_bps =
            Self::calculate_output_and_price_impact(env, &path, input_amount).1;
        Some(path)
    }

    /// Find multi-hop path (up to 3 edges)
    fn find_multi_hop_path(
        env: &Env,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
    ) -> Option<SwapPath> {
        let mut visited: Vec<Address> = Vec::new(env);
        visited.push_back(input_token.clone());

        // Depth-first search with backtracking to find a path
        if let Some((path_tokens, path_pools, output)) = Self::bfs_find_path(
            env,
            input_token,
            output_token,
            &mut visited,
            input_amount,
            0,
        ) {
            let mut path = SwapPath {
                tokens: path_tokens,
                pools: path_pools,
                expected_output: output,
                price_impact_bps: 0,
            };
            path.price_impact_bps =
                Self::calculate_output_and_price_impact(env, &path, input_amount).1;
            return Some(path);
        }

        None
    }

    /// Bounded depth-first path finding with depth-aware pool selection
    fn bfs_find_path(
        env: &Env,
        current: &Address,
        target: &Address,
        visited: &mut Vec<Address>,
        amount: i128,
        depth: u32,
    ) -> Option<(Vec<Address>, Vec<Address>, i128)> {
        if depth >= MAX_PATH_LENGTH {
            return None;
        }

        let pools = Self::get_pools(env);

        // Collect all pools that connect to current token with their depth scores
        let mut pool_candidates: Vec<(PoolInfo, Address)> = Vec::new(env);

        for (_, pool) in pools.iter() {
            if let Some(next_token) = if pool.token_a == *current {
                Some(pool.token_b.clone())
            } else if pool.token_b == *current {
                Some(pool.token_a.clone())
            } else {
                None
            } {
                // Skip if already visited
                let mut already_visited = false;
                for v in visited.iter() {
                    if v == next_token {
                        already_visited = true;
                        break;
                    }
                }
                if !already_visited {
                    pool_candidates.push_back((pool, next_token));
                }
            }
        }

        // Sort by depth score (highest first) using simple bubble sort
        // In production, consider using a more efficient sorting algorithm
        let n = pool_candidates.len();
        for i in 0..n {
            for j in 0..(n - i - 1) {
                let (pool_a, _) = pool_candidates.get(j).unwrap();
                let (pool_b, _) = pool_candidates.get(j + 1).unwrap();
                if pool_a.depth_score() < pool_b.depth_score() {
                    // Swap
                    let temp = pool_candidates.get(j).unwrap().clone();
                    pool_candidates.set(j, pool_candidates.get(j + 1).unwrap().clone());
                    pool_candidates.set(j + 1, temp);
                }
            }
        }

        // Try pools in order of depth score (highest first)
        for (pool, next_token) in pool_candidates.iter() {
            // Calculate output for this leg
            let Some(output) = Self::calculate_direct_swap_output_for_pool(&pool, current, amount)
                .filter(|output| *output > 0)
            else {
                // A bad candidate must not hide a viable sibling route.
                continue;
            };

            if next_token == *target {
                // Found target
                let mut tokens = Vec::new(env);
                for v in visited.iter() {
                    tokens.push_back(v);
                }
                tokens.push_back(next_token);

                let mut pools_list = Vec::new(env);
                pools_list.push_back(pool.pool_address);

                return Some((tokens, pools_list, output));
            }

            // Continue BFS
            visited.push_back(next_token.clone());
            if let Some((final_tokens, final_pools, final_output)) =
                Self::bfs_find_path(env, &next_token, target, visited, output, depth + 1)
            {
                let mut pools_list = Vec::new(env);
                pools_list.push_back(pool.pool_address);
                for p in final_pools.iter() {
                    pools_list.push_back(p);
                }

                return Some((final_tokens, pools_list, final_output));
            }
            visited.pop_back();
        }

        None
    }

    /// Calculate output amount for a path
    fn calculate_output_amount(env: &Env, path: &SwapPath, input_amount: i128) -> i128 {
        if path.tokens.len() != path.pools.len() + 1 || path.pools.is_empty() {
            return 0;
        }
        let pools = Self::get_pools(env);
        let mut amount = input_amount;
        for i in 0..path.pools.len() {
            let Some(pool) = pools.get(path.pools.get(i).unwrap()) else {
                return 0;
            };
            let from = path.tokens.get(i).unwrap();
            let to = path.tokens.get(i + 1).unwrap();
            if !((pool.token_a == from && pool.token_b == to)
                || (pool.token_b == from && pool.token_a == to))
            {
                return 0;
            }
            let Some(output) = Self::calculate_direct_swap_output_for_pool(&pool, &from, amount)
            else {
                return 0;
            };
            amount = output;
        }
        amount
    }

    /// Output and compounded price impact (bps) for a whole route.
    ///
    /// Each hop's impact is derived from that pool's reserves (see
    /// `calculate_direct_swap`): the share of the spot price retained after
    /// the hop. Retained shares compound across hops, so a routed quote
    /// reports a larger impact than any single hop, and a direct quote
    /// reports exactly its one hop's impact — never a placeholder zero
    /// unless the route genuinely has no impact.
    fn calculate_output_and_price_impact(
        env: &Env,
        path: &SwapPath,
        input_amount: i128,
    ) -> (i128, i128) {
        if path.tokens.len() != path.pools.len() + 1 || path.pools.is_empty() {
            return (0, 0);
        }
        let pools = Self::get_pools(env);
        let mut amount = input_amount;
        // Share of spot price retained so far, in bps.
        let mut retained_bps = BPS_DIVISOR;
        for i in 0..path.pools.len() {
            let Some(pool) = pools.get(path.pools.get(i).unwrap()) else {
                return (0, 0);
            };
            let from = path.tokens.get(i).unwrap();
            let to = path.tokens.get(i + 1).unwrap();
            if !((pool.token_a == from && pool.token_b == to)
                || (pool.token_b == from && pool.token_a == to))
            {
                return (0, 0);
            }
            let (output, hop_impact_bps) = Self::calculate_direct_swap(&pool, &from, amount);
            if output <= 0 {
                return (0, 0);
            }
            retained_bps = retained_bps * (BPS_DIVISOR - hop_impact_bps) / BPS_DIVISOR;
            amount = output;
        }
        (amount, BPS_DIVISOR - retained_bps)
    }

    /// Calculate path output
    fn calculate_path_output(env: &Env, tokens: &Vec<Address>, input_amount: i128) -> i128 {
        if tokens.len() < 2 || input_amount <= 0 {
            return 0;
        }
        let mut amount = input_amount;

        for i in 0..(tokens.len() - 1) {
            let from = tokens.get(i).unwrap();
            let to = tokens.get(i + 1).unwrap();

            amount = Self::calculate_single_swap_output(env, &from, &to, amount);
        }

        amount
    }

    /// Calculate single swap output
    fn calculate_single_swap_output(
        env: &Env,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
    ) -> i128 {
        let pools = Self::get_pools(env);

        // Find matching pool
        for (_, pool) in pools.iter() {
            if (pool.token_a == *input_token && pool.token_b == *output_token)
                || (pool.token_a == *output_token && pool.token_b == *input_token)
            {
                let (output, _) = Self::calculate_direct_swap(&pool, input_token, input_amount);
                return output;
            }
        }

        0
    }

    /// Calculate direct swap output for a specific pool
    fn calculate_direct_swap_output_for_pool(
        pool: &PoolInfo,
        input_token: &Address,
        input_amount: i128,
    ) -> Option<i128> {
        let (reserve_in, reserve_out) = if pool.token_a == *input_token {
            (pool.reserve_a, pool.reserve_b)
        } else if pool.token_b == *input_token {
            (pool.reserve_b, pool.reserve_a)
        } else {
            return None;
        };

        if input_amount <= 0
            || reserve_in <= 0
            || reserve_out <= 0
            || pool.token_a == pool.token_b
            || pool.fee_bps >= 10_000
        {
            return None;
        }
        // Constant product formula: x * y = k
        // (x + dx) * (y - dy) = k
        // dy = y * dx / (x + dx)
        let fee_multiplier = BPS_DIVISOR - pool.fee_bps as i128;
        let input_with_fee = input_amount.checked_mul(fee_multiplier)?;

        let numerator = input_with_fee.checked_mul(reserve_out)?;
        let denominator = reserve_in
            .checked_mul(BPS_DIVISOR)?
            .checked_add(input_with_fee)?;

        Some(numerator / denominator)
    }

    /// Calculate direct swap with price impact
    fn calculate_direct_swap(
        pool: &PoolInfo,
        input_token: &Address,
        input_amount: i128,
    ) -> (i128, i128) {
        let (output, price_impact) = if let Some(output) =
            Self::calculate_direct_swap_output_for_pool(pool, input_token, input_amount)
        {
            // Calculate price impact
            let (reserve_in, reserve_out) = if pool.token_a == *input_token {
                (pool.reserve_a, pool.reserve_b)
            } else {
                (pool.reserve_b, pool.reserve_a)
            };
            // Ratio against the directional spot price. Use the SDK's wide
            // integer for this diagnostic so rounding cannot produce a
            // negative impact or overflow intermediate products.
            let env = input_token.env();
            let wide = |value: i128| soroban_sdk::U256::from_u128(env, value as u128);
            let execution = wide(output).mul(&wide(reserve_in)).mul(&wide(BPS_DIVISOR));
            let spot = wide(input_amount).mul(&wide(reserve_out));
            let retained = execution
                .div(&spot)
                .to_u128()
                .unwrap()
                .min(BPS_DIVISOR as u128);
            let impact_bps = BPS_DIVISOR - retained as i128;

            (output, impact_bps)
        } else {
            (0, 0)
        };

        (output, price_impact)
    }

    /// Calculate minimum output with slippage protection
    fn calculate_minimum_output(expected: i128, slippage_bps: u32) -> i128 {
        Self::require_valid_slippage(slippage_bps);
        Self::scale_bps(expected, BPS_DIVISOR as u32 - slippage_bps)
    }

    /// Scale a nonnegative amount by at most 10,000 bps without overflow.
    fn scale_bps(amount: i128, bps: u32) -> i128 {
        (amount / BPS_DIVISOR) * i128::from(bps)
            + (amount % BPS_DIVISOR) * i128::from(bps) / BPS_DIVISOR
    }

    /// Effective fee rate (in bps) charged by the pools on a route.
    ///
    /// Fees compound across hops, so three 30 bps pools cost more than 90 bps
    /// of the amount that leaves the last one. A pool that cannot be loaded is
    /// treated as a total loss, so a broken path never looks cheaper than it is.
    fn pool_fee_bps_for_path(env: &Env, pools: &Vec<Address>) -> u32 {
        let pool_map = Self::get_pools(env);
        let mut kept: i128 = BPS_DIVISOR;

        for i in 0..pools.len() {
            let fee = match pool_map.get(pools.get(i).unwrap()) {
                Some(pool) => i128::from(pool.fee_bps.min(BPS_DIVISOR as u32)),
                None => BPS_DIVISOR,
            };
            kept = kept * (BPS_DIVISOR - fee) / BPS_DIVISOR;
        }

        (BPS_DIVISOR - kept) as u32
    }

    /// Effective total fee (in bps) of a route: the compounded pool fee followed
    /// by the protocol treasury fee taken from the output.
    fn total_fee_bps(pool_fee_bps: u32) -> u32 {
        let kept = BPS_DIVISOR - i128::from(pool_fee_bps.min(BPS_DIVISOR as u32));
        let kept_after_protocol =
            kept * (BPS_DIVISOR - i128::from(PROTOCOL_TREASURY_FEE_BPS)) / BPS_DIVISOR;
        (BPS_DIVISOR - kept_after_protocol) as u32
    }

    /// Output of the same route priced with zero pool fees, used to express the
    /// pool fees in output units.
    fn fee_free_output(env: &Env, path: &SwapPath, input_amount: i128) -> Option<i128> {
        let pool_map = Self::get_pools(env);
        let mut amount = input_amount;

        for i in 0..path.pools.len() {
            let mut pool = pool_map.get(path.pools.get(i).unwrap())?;
            pool.fee_bps = 0;
            amount = Self::calculate_direct_swap_output_for_pool(
                &pool,
                &path.tokens.get(i).unwrap(),
                amount,
            )?;
        }

        Some(amount)
    }

    /// Build the per-hop and compounded fee picture for a resolved route.
    fn build_route_fee_quote(
        env: &Env,
        path: &SwapPath,
        route_type: RouteType,
        input_amount: i128,
    ) -> Option<RouteFeeQuote> {
        let pool_map = Self::get_pools(env);
        let mut legs: Vec<RouteFeeLeg> = Vec::new(env);
        let mut amount = input_amount;

        for i in 0..path.pools.len() {
            let pool = pool_map.get(path.pools.get(i).unwrap())?;
            let token_in = path.tokens.get(i).unwrap();
            let token_out = path.tokens.get(i + 1).unwrap();
            let output = Self::calculate_direct_swap_output_for_pool(&pool, &token_in, amount)?;

            legs.push_back(RouteFeeLeg {
                pool: pool.pool_address.clone(),
                token_in,
                token_out,
                pool_fee_bps: pool.fee_bps,
                input_amount: amount,
                pool_fee: Self::scale_bps(amount, pool.fee_bps.min(BPS_DIVISOR as u32)),
                output_amount: output,
            });
            amount = output;
        }

        let expected_output = amount;
        let pool_fee_bps = Self::pool_fee_bps_for_path(env, &path.pools);
        let protocol_fee = Self::scale_bps(expected_output, PROTOCOL_TREASURY_FEE_BPS);
        let pool_fee_in_output = Self::fee_free_output(env, path, input_amount)?
            .saturating_sub(expected_output)
            .max(0);

        Some(RouteFeeQuote {
            path: path.tokens.clone(),
            pools: path.pools.clone(),
            route_type,
            input_amount,
            expected_output,
            legs,
            pool_fee_bps,
            protocol_fee_bps: PROTOCOL_TREASURY_FEE_BPS,
            protocol_fee,
            pool_fee_in_output,
            total_fee_in_output: pool_fee_in_output.saturating_add(protocol_fee),
            total_fee_bps: Self::total_fee_bps(pool_fee_bps),
        })
    }

    /// Execute pool swap
    fn execute_pool_swap(
        env: &Env,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
        _is_reverse: bool,
    ) -> i128 {
        // In production, call the actual pool contract
        // For now, return calculated amount
        Self::calculate_single_swap_output(env, input_token, output_token, input_amount)
    }

    /// Try swap and return result
    fn try_swap(
        env: &Env,
        user: &Address,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
        min_output: i128,
    ) -> Result<i128, SwapError> {
        // A self-swap already in the retry queue must fail here, not panic in
        // `swap`, so `retry_failed_swaps` still processes the rest of the batch.
        if input_token == output_token {
            return Err(SwapError::InvalidPath);
        }

        // Find best path
        let (path, _) = Self::find_best_path(env, input_token, output_token, input_amount);
        if path.pools.is_empty() {
            return Err(SwapError::NoPoolFound);
        }

        let expected_output = Self::calculate_path_output(env, &path.tokens, input_amount);
        if expected_output < min_output {
            return Err(SwapError::SlippageExceeded);
        }

        // Execute swap
        let output = Self::swap(
            env.clone(),
            user.clone(),
            input_token.clone(),
            output_token.clone(),
            input_amount,
            min_output,
            path.tokens,
            None,
        );

        Ok(output)
    }

    /// Queue failed swap for retry
    fn queue_swap_for_retry(
        env: &Env,
        user: &Address,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
        min_output: i128,
        max_retries: u32,
    ) {
        let swap_id = Self::get_next_swap_id(env);

        let pending_swap = PendingSwap {
            swap_id,
            user: user.clone(),
            input_token: input_token.clone(),
            output_token: output_token.clone(),
            input_amount,
            min_output,
            retry_count: 0,
            max_retries,
            timestamp: env.ledger().timestamp(),
        };

        // Store pending swap
        let key = Symbol::new(env, "pending_swap");
        let mut pending: Map<u64, PendingSwap> =
            env.storage().instance().get(&key).unwrap_or(Map::new(env));

        pending.set(swap_id, pending_swap);
        env.storage().instance().set(&key, &pending);

        env.events().publish(
            ("swap_queued_for_retry",),
            (
                swap_id,
                user,
                input_token,
                output_token,
                input_amount,
                max_retries,
            ),
        );
    }

    /// Record completed swap
    fn record_swap(
        env: &Env,
        user: &Address,
        input_token: &Address,
        output_token: &Address,
        input_amount: i128,
        output_amount: i128,
        path: &Vec<Address>,
        protocol_fee: i128,
        success: bool,
    ) -> u64 {
        let swap_id = Self::get_next_swap_id(env);

        let _record = SwapRecord {
            swap_id,
            user: user.clone(),
            input_token: input_token.clone(),
            output_token: output_token.clone(),
            input_amount,
            output_amount,
            path: path.clone(),
            protocol_fee,
            timestamp: env.ledger().timestamp(),
            success,
        };

        // Update protocol stats
        let total_swaps: u64 = env
            .storage()
            .instance()
            .get(&Symbol::new(env, "total_swaps"))
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&Symbol::new(env, "total_swaps"), &(total_swaps + 1));

        let total_volume: i128 = env
            .storage()
            .instance()
            .get(&Symbol::new(env, "total_volume"))
            .unwrap_or(0);
        env.storage().instance().set(
            &Symbol::new(env, "total_volume"),
            &(total_volume + input_amount),
        );

        let total_fees: i128 = env
            .storage()
            .instance()
            .get(&Symbol::new(env, "total_fees"))
            .unwrap_or(0);
        env.storage().instance().set(
            &Symbol::new(env, "total_fees"),
            &(total_fees + protocol_fee),
        );

        swap_id
    }

    fn get_next_swap_id(env: &Env) -> u64 {
        let id: u64 = env
            .storage()
            .instance()
            .get(&Symbol::new(env, "next_swap_id"))
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&Symbol::new(env, "next_swap_id"), &(id + 1));
        id
    }
}

#[cfg(test)]
#[path = "swap_router_fuzz.rs"]
mod fuzz_tests;

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use soroban_sdk::{testutils::Address as _, Env};

    #[test]
    fn test_oracle_pause_blocks_update_pool_reserves() {
        let env = Env::default();
        let contract = env.register(SwapRouter, ());
        env.as_contract(&contract, || {
            let admin = Address::generate(&env);
            let treasury = Address::generate(&env);
            let xlm_token = Address::generate(&env);

            SwapRouter::initialize(env.clone(), admin.clone(), treasury, xlm_token);

            // Add a pool
            let pool_address = Address::generate(&env);
            let token_a = Address::generate(&env);
            let token_b = Address::generate(&env);
            SwapRouter::add_pool(
                env.clone(),
                admin.clone(),
                pool_address.clone(),
                token_a,
                token_b,
                30, // 0.3% fee
                false,
            );

            // Pause oracle ingestion
            SwapRouter::pause_oracle(env.clone(), admin.clone());

            // Try to update pool reserves - should fail
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                SwapRouter::update_pool_reserves(env.clone(), pool_address.clone(), 1000, 2000)
            }));
            assert!(result.is_err());

            // Unpause oracle ingestion
            SwapRouter::unpause_oracle(env.clone(), admin.clone());

            // Now update should succeed
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                SwapRouter::update_pool_reserves(env.clone(), pool_address.clone(), 1000, 2000)
            }));
            assert!(matches!(result, Ok(Ok(()))));
        });
    }

    #[test]
    fn test_oracle_pause_unpause() {
        let env = Env::default();
        let contract = env.register(SwapRouter, ());
        env.as_contract(&contract, || {
            let admin = Address::generate(&env);
            let treasury = Address::generate(&env);
            let xlm_token = Address::generate(&env);

            SwapRouter::initialize(env.clone(), admin.clone(), treasury, xlm_token);

            // Initially not paused
            assert!(!SwapRouter::is_oracle_paused(env.clone()));

            // Pause oracle
            SwapRouter::pause_oracle(env.clone(), admin.clone());
            assert!(SwapRouter::is_oracle_paused(env.clone()));

            // Unpause oracle
            SwapRouter::unpause_oracle(env.clone(), admin.clone());
            assert!(!SwapRouter::is_oracle_paused(env.clone()));
        });
    }

    #[test]
    fn test_oracle_pause_requires_admin() {
        let env = Env::default();
        let contract = env.register(SwapRouter, ());
        env.as_contract(&contract, || {
            let admin = Address::generate(&env);
            let non_admin = Address::generate(&env);
            let treasury = Address::generate(&env);
            let xlm_token = Address::generate(&env);

            SwapRouter::initialize(env.clone(), admin, treasury, xlm_token);

            // Try to pause with non-admin - should panic
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                SwapRouter::pause_oracle(env.clone(), non_admin.clone());
            }));
            assert!(result.is_err());

            // Try to unpause with non-admin - should panic
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                SwapRouter::unpause_oracle(env.clone(), non_admin.clone());
            }));
            assert!(result.is_err());
        });
    }

    fn assert_panic_contains<F>(f: F, expected: &str)
    where
        F: FnOnce(),
    {
        // `AssertUnwindSafe` is required because the `Env` handle is interior
        // mutable; the test only asserts that the call panics.
        let payload =
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).expect_err("expected panic");
        let message = payload
            .downcast_ref::<String>()
            .map(String::as_str)
            .or_else(|| payload.downcast_ref::<&str>().copied())
            .unwrap_or("");
        assert!(
            message.contains(expected),
            "panic message did not contain {:?}: {:?}",
            expected,
            message
        );
    }

    #[test]
    fn test_uninitialized_admin_and_treasury_are_rejected_with_clear_errors() {
        let env = Env::default();
        let contract = env.register(SwapRouter, ());
        env.as_contract(&contract, || {
            let admin = Address::generate(&env);
            let user = Address::generate(&env);
            let input_token = Address::generate(&env);
            let output_token = Address::generate(&env);
            let path = Vec::from_array(&env, [input_token.clone(), output_token.clone()]);

            assert_panic_contains(
                || SwapRouter::pause_oracle(env.clone(), admin.clone()),
                "admin not configured",
            );

            assert_panic_contains(
                || {
                    SwapRouter::swap(
                        env.clone(),
                        user,
                        input_token,
                        output_token,
                        1_000,
                        900,
                        path,
                        None,
                    );
                },
                "treasury not configured",
            );
        });
    }

    #[test]
    fn test_oracle_pause_independent_from_global_pause() {
        let env = Env::default();
        let contract = env.register(SwapRouter, ());
        env.as_contract(&contract, || {
            let admin = Address::generate(&env);
            let treasury = Address::generate(&env);
            let xlm_token = Address::generate(&env);

            SwapRouter::initialize(env.clone(), admin.clone(), treasury, xlm_token);

            // Add a pool
            let pool_address = Address::generate(&env);
            let token_a = Address::generate(&env);
            let token_b = Address::generate(&env);
            SwapRouter::add_pool(
                env.clone(),
                admin.clone(),
                pool_address.clone(),
                token_a,
                token_b,
                30,
                false,
            );

            // Pause oracle only
            SwapRouter::pause_oracle(env.clone(), admin.clone());
            assert!(SwapRouter::is_oracle_paused(env.clone()));

            // Oracle update should fail
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                SwapRouter::update_pool_reserves(env.clone(), pool_address.clone(), 1000, 2000)
            }));
            assert!(result.is_err());

            // Unpause oracle
            SwapRouter::unpause_oracle(env.clone(), admin.clone());
            assert!(!SwapRouter::is_oracle_paused(env.clone()));

            // Oracle update should now succeed
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                SwapRouter::update_pool_reserves(env.clone(), pool_address.clone(), 1000, 2000)
            }));
            assert!(matches!(result, Ok(Ok(()))));
        });
    }

    // ==================== Route fee visibility (#255) ====================

    /// Deploy a router with one pool per provided `(token_a, token_b, fee_bps)`.
    fn setup_router(
        env: &Env,
        xlm_token: &Address,
        pools: &[(Address, Address, u32)],
        reserves: i128,
    ) -> Address {
        let contract = env.register(SwapRouter, ());
        let admin = Address::generate(env);
        let treasury = Address::generate(env);

        env.as_contract(&contract, || {
            SwapRouter::initialize(
                env.clone(),
                admin.clone(),
                treasury.clone(),
                xlm_token.clone(),
            );

            for (token_a, token_b, fee_bps) in pools.iter() {
                let pool_address = Address::generate(env);
                SwapRouter::add_pool(
                    env.clone(),
                    admin.clone(),
                    pool_address.clone(),
                    token_a.clone(),
                    token_b.clone(),
                    *fee_bps,
                    false,
                );
                SwapRouter::update_pool_reserves(env.clone(), pool_address, reserves, reserves)
                    .unwrap();
            }
        });

        contract
    }

    #[test]
    fn test_quote_exposes_effective_route_fee() {
        // A consumer reading a quote must see what the route costs, not only
        // the protocol fee: the pool fee is the dominant cost on most swaps.
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);

        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            let quote =
                SwapRouter::get_quote(env.clone(), token_a.clone(), token_b.clone(), 1_000, None);

            assert_eq!(quote.pool_fee_bps, 30, "pool fee must be exposed");
            assert_eq!(quote.protocol_fee_bps, PROTOCOL_TREASURY_FEE_BPS);
            // 1 - (1 - 0.003) * (1 - 0.0025) = 55 bps compounded.
            assert_eq!(quote.total_fee_bps, 55, "effective route fee is compounded");
            assert_eq!(
                quote.protocol_fee,
                SwapRouter::scale_bps(quote.expected_output, PROTOCOL_TREASURY_FEE_BPS)
            );
        });

        // A pool that charges nothing costs only the protocol fee.
        let free_token_a = Address::generate(&env);
        let free_token_b = Address::generate(&env);
        let free_contract = setup_router(
            &env,
            &xlm_token,
            &[(free_token_a.clone(), free_token_b.clone(), 0)],
            1_000_000,
        );
        env.as_contract(&free_contract, || {
            let free_quote =
                SwapRouter::get_quote(env.clone(), free_token_a, free_token_b, 1_000, None);
            assert_eq!(free_quote.pool_fee_bps, 0);
            assert_eq!(free_quote.total_fee_bps, PROTOCOL_TREASURY_FEE_BPS);
        });
    }

    #[test]
    fn test_route_fees_query_breaks_down_each_hop() {
        // The companion query must report the same costs the quote uses, in
        // enough detail to audit a route hop by hop.
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);

        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            let fees =
                SwapRouter::get_route_fees(env.clone(), token_a.clone(), token_b.clone(), 1_000)
                    .unwrap();
            let quote =
                SwapRouter::get_quote(env.clone(), token_a.clone(), token_b.clone(), 1_000, None);

            assert_eq!(fees.legs.len(), 1);
            assert_eq!(fees.route_type, RouteType::Direct);
            assert_eq!(fees.expected_output, quote.expected_output);
            assert_eq!(fees.protocol_fee, quote.protocol_fee);
            assert_eq!(fees.pool_fee_bps, quote.pool_fee_bps);
            assert_eq!(fees.total_fee_bps, quote.total_fee_bps);

            let leg = fees.legs.get(0).unwrap();
            assert_eq!(leg.input_amount, 1_000);
            assert_eq!(leg.pool_fee_bps, 30);
            // 0.3% of the 1,000 entering the hop.
            assert_eq!(leg.pool_fee, 3);
            assert_eq!(leg.output_amount, quote.expected_output);

            // The same route priced without pool fees would return 999, so the
            // pool fee costs 3 in output units on top of the 2 protocol fee.
            assert_eq!(fees.pool_fee_in_output, 3);
            assert_eq!(fees.total_fee_in_output, 5);
            assert_eq!(
                fees.total_fee_in_output,
                fees.pool_fee_in_output + fees.protocol_fee
            );
        });
    }

    #[test]
    fn test_route_fees_compound_across_hops() {
        // Multi-hop routes pay a fee on every leg, and the second leg's fee is
        // charged on the output of the first: the effective rate must compound
        // instead of summing the two configured rates.
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);

        let contract = setup_router(
            &env,
            &xlm_token,
            &[
                (token_a.clone(), xlm_token.clone(), 30),
                (xlm_token.clone(), token_b.clone(), 30),
            ],
            1_000_000,
        );

        env.as_contract(&contract, || {
            let fees =
                SwapRouter::get_route_fees(env.clone(), token_a.clone(), token_b.clone(), 1_000)
                    .unwrap();
            let quote =
                SwapRouter::get_quote(env.clone(), token_a.clone(), token_b.clone(), 1_000, None);

            assert_eq!(fees.route_type, RouteType::XLMHop);
            assert_eq!(fees.legs.len(), 2);
            // 1 - 0.997 * 0.997 = 59.91 bps, recorded as 60 by the
            // basis-point arithmetic; summing the two configured rates would
            // also give 60 here, so the compounding is checked on the totals.
            assert_eq!(fees.pool_fee_bps, 60);
            assert_eq!(fees.total_fee_bps, 85);

            let first = fees.legs.get(0).unwrap();
            let second = fees.legs.get(1).unwrap();
            assert_eq!(first.output_amount, second.input_amount);
            assert_eq!(second.output_amount, fees.expected_output);
            assert_eq!(fees.expected_output, quote.expected_output);
            assert_eq!(
                fees.total_fee_in_output,
                fees.pool_fee_in_output + fees.protocol_fee
            );
            assert!(
                fees.pool_fee_in_output > first.pool_fee,
                "the second hop also charges a pool fee"
            );
        });
    }

    #[test]
    fn test_route_fees_without_pool_reports_no_route() {
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);

        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            let unknown = Address::generate(&env);
            let result =
                SwapRouter::get_route_fees(env.clone(), token_a.clone(), unknown.clone(), 1_000);
            assert_eq!(result, Err(SwapError::NoPoolFound));

            // Same input token on both sides is not a route.
            let result =
                SwapRouter::get_route_fees(env.clone(), token_a.clone(), token_a.clone(), 1_000);
            assert_eq!(result, Err(SwapError::InvalidPath));
        });
    }

    #[test]
    #[should_panic(expected = "InvalidPath")]
    fn test_swap_rejects_self_swap() {
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let user = Address::generate(&env);

        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            // A round trip A -> B -> A: every hop is valid, but input and
            // output are the same token. Rejected before any transfer.
            SwapRouter::swap(
                env.clone(),
                user.clone(),
                token_a.clone(),
                token_a.clone(),
                1_000,
                1,
                soroban_sdk::vec![&env, token_a.clone(), token_b.clone(), token_a.clone()],
                None,
            );
        });
    }

    #[test]
    fn test_swap_with_retry_rejects_self_swap_without_queueing() {
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let user = Address::generate(&env);

        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            let result = SwapRouter::swap_with_retry(
                env.clone(),
                user.clone(),
                token_a.clone(),
                token_a.clone(),
                1_000,
                1,
                3,
            );
            // InvalidPath, not the TransferFailed a queued retry would return.
            assert_eq!(result, Err(SwapError::InvalidPath));

            let pending: Map<u64, PendingSwap> = env
                .storage()
                .instance()
                .get(&Symbol::new(&env, "pending_swap"))
                .unwrap_or(Map::new(&env));
            assert!(
                pending.is_empty(),
                "a self-swap must not be queued for retry"
            );
        });
    }

    fn swap_with_path(env: &Env, contract: &Address, tokens: [&Address; 2], path: Vec<Address>) {
        let user = Address::generate(env);
        env.as_contract(contract, || {
            SwapRouter::swap(
                env.clone(),
                user,
                tokens[0].clone(),
                tokens[1].clone(),
                1_000,
                1,
                path,
                None,
            );
        });
    }

    #[test]
    #[should_panic(expected = "InvalidPath")]
    fn test_swap_rejects_circular_route() {
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        // A -> B -> A ends where it started, whatever output token is named.
        let path = soroban_sdk::vec![&env, token_a.clone(), token_b.clone(), token_a.clone()];
        swap_with_path(&env, &contract, [&token_a, &token_b], path);
    }

    #[test]
    #[should_panic(expected = "InvalidPath")]
    fn test_swap_rejects_path_not_starting_at_input_token() {
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        let path = soroban_sdk::vec![&env, token_b.clone(), token_a.clone()];
        swap_with_path(&env, &contract, [&token_a, &token_b], path);
    }

    #[test]
    #[should_panic(expected = "InvalidPath")]
    fn test_swap_rejects_hop_to_same_token() {
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        let path = soroban_sdk::vec![&env, token_a.clone(), token_a.clone(), token_b.clone()];
        swap_with_path(&env, &contract, [&token_a, &token_b], path);
    }

    #[test]
    fn test_swap_with_retry_still_queues_other_failed_swaps() {
        // The self-swap guard must not stop ordinary failed swaps from queueing.
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let token_b = Address::generate(&env);
        let token_c = Address::generate(&env);
        let user = Address::generate(&env);
        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), token_b.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            // No pool serves A -> C, so the swap fails and is queued.
            let result = SwapRouter::swap_with_retry(
                env.clone(),
                user.clone(),
                token_a.clone(),
                token_c.clone(),
                1_000,
                1,
                3,
            );
            assert_eq!(result, Err(SwapError::TransferFailed));

            let pending: Map<u64, PendingSwap> = env
                .storage()
                .instance()
                .get(&Symbol::new(&env, "pending_swap"))
                .unwrap_or(Map::new(&env));
            assert_eq!(pending.len(), 1);
        });
    }

    #[test]
    fn test_retry_failed_swaps_fails_queued_self_swap_without_panicking() {
        // A self-swap queued before this check existed must be retried as a
        // failure, not abort the whole admin batch.
        let env = Env::default();
        let xlm_token = Address::generate(&env);
        let token_a = Address::generate(&env);
        let user = Address::generate(&env);
        // An A <-> XLM pool gives the router an A -> XLM -> A route to find.
        let contract = setup_router(
            &env,
            &xlm_token,
            &[(token_a.clone(), xlm_token.clone(), 30)],
            1_000_000,
        );

        env.as_contract(&contract, || {
            let key = Symbol::new(&env, "pending_swap");
            let mut pending: Map<u64, PendingSwap> = Map::new(&env);
            pending.set(
                7,
                PendingSwap {
                    swap_id: 7,
                    user: user.clone(),
                    input_token: token_a.clone(),
                    output_token: token_a.clone(),
                    input_amount: 1_000,
                    min_output: 1,
                    retry_count: 0,
                    max_retries: 3,
                    timestamp: 0,
                },
            );
            env.storage().instance().set(&key, &pending);

            let admin = SwapRouter::get_admin(env.clone());
            let retried = SwapRouter::retry_failed_swaps(env.clone(), admin);
            assert_eq!(retried, 0);

            let remaining: Map<u64, PendingSwap> = env.storage().instance().get(&key).unwrap();
            assert_eq!(remaining.get(7).unwrap().retry_count, 1);
        });
    }

    // ==================== Per-pair default slippage (#248) ====================

    /// Router with deep `a/b` and `a/c` pools. Returns `(router, admin, a, b, c)`.
    fn setup_pair_slippage(env: &Env) -> (Address, Address, Address, Address, Address) {
        let router = env.register(SwapRouter, ());
        let admin = Address::generate(env);
        let (a, b, c) = (
            Address::generate(env),
            Address::generate(env),
            Address::generate(env),
        );

        env.as_contract(&router, || {
            let (treasury, xlm) = (Address::generate(env), Address::generate(env));
            SwapRouter::initialize(env.clone(), admin.clone(), treasury, xlm);
            add_deep_pool(env, &admin, &a, &b);
            add_deep_pool(env, &admin, &a, &c);
        });

        (router, admin, a, b, c)
    }

    fn add_deep_pool(e: &Env, admin: &Address, x: &Address, y: &Address) {
        let pool = Address::generate(e);
        let (x, y) = (x.clone(), y.clone());
        SwapRouter::add_pool(e.clone(), admin.clone(), pool.clone(), x, y, 30, false);
        SwapRouter::update_pool_reserves(e.clone(), pool, 1_000_000, 1_000_000).unwrap();
    }

    fn set_pair(e: &Env, admin: &Address, x: &Address, y: &Address, bps: u32) {
        SwapRouter::set_pair_slippage(e.clone(), admin.clone(), x.clone(), y.clone(), bps);
    }

    fn remove_pair(e: &Env, admin: &Address, x: &Address, y: &Address) {
        SwapRouter::remove_pair_slippage(e.clone(), admin.clone(), x.clone(), y.clone());
    }

    fn pair_slip(e: &Env, x: &Address, y: &Address) -> Option<u32> {
        SwapRouter::get_pair_slippage(e.clone(), x.clone(), y.clone())
    }

    fn effective(e: &Env, x: &Address, y: &Address) -> u32 {
        SwapRouter::get_effective_slippage(e.clone(), x.clone(), y.clone())
    }

    fn quote(e: &Env, x: &Address, y: &Address, slippage: Option<u32>) -> SwapQuote {
        SwapRouter::get_quote(e.clone(), x.clone(), y.clone(), 100_000, slippage)
    }

    fn min_out(quote: &SwapQuote, bps: u32) -> i128 {
        SwapRouter::calculate_minimum_output(quote.expected_output, bps)
    }

    #[test]
    fn test_pair_without_override_uses_global_default() {
        let env = Env::default();
        let (router, _admin, a, b, _c) = setup_pair_slippage(&env);

        env.as_contract(&router, || {
            assert_eq!(pair_slip(&env, &a, &b), None);
            assert_eq!(effective(&env, &a, &b), DEFAULT_MAX_SLIPPAGE_BPS);

            let q = quote(&env, &a, &b, None);
            assert_eq!(q.minimum_output, min_out(&q, DEFAULT_MAX_SLIPPAGE_BPS));
        });
    }

    #[test]
    fn test_pair_override_takes_precedence_over_default_in_both_directions() {
        let env = Env::default();
        let (router, admin, a, b, c) = setup_pair_slippage(&env);

        env.as_contract(&router, || {
            set_pair(&env, &admin, &a, &b, 10);

            // The lookup does not depend on token order.
            assert_eq!(pair_slip(&env, &b, &a), Some(10));
            assert_eq!(effective(&env, &b, &a), 10);

            let forward = quote(&env, &a, &b, None);
            assert_eq!(forward.minimum_output, min_out(&forward, 10));
            let reverse = quote(&env, &b, &a, None);
            assert_eq!(reverse.minimum_output, min_out(&reverse, 10));
            assert_ne!(
                forward.minimum_output,
                min_out(&forward, DEFAULT_MAX_SLIPPAGE_BPS),
                "the override must change the quoted bound"
            );

            let direct = SwapRouter::get_direct_quote(env.clone(), a.clone(), b.clone(), 100_000);
            let direct = direct.unwrap();
            assert_eq!(direct.minimum_output, min_out(&direct, 10));

            // Other pairs keep the global default.
            assert_eq!(pair_slip(&env, &a, &c), None);
            assert_eq!(effective(&env, &a, &c), DEFAULT_MAX_SLIPPAGE_BPS);
        });
    }

    #[test]
    fn test_explicit_quote_slippage_beats_pair_override() {
        let env = Env::default();
        let (router, admin, a, b, _c) = setup_pair_slippage(&env);

        env.as_contract(&router, || {
            set_pair(&env, &admin, &a, &b, 10);

            let q = quote(&env, &a, &b, Some(50));
            assert_eq!(q.minimum_output, min_out(&q, 50));
        });
    }

    #[test]
    fn test_pair_override_survives_default_change_and_can_be_removed() {
        let env = Env::default();
        let (router, admin, a, b, c) = setup_pair_slippage(&env);

        env.as_contract(&router, || {
            set_pair(&env, &admin, &a, &b, 10);
            SwapRouter::update_default_slippage(env.clone(), admin.clone(), 40);

            assert_eq!(effective(&env, &a, &b), 10);
            assert_eq!(effective(&env, &a, &c), 40);

            remove_pair(&env, &admin, &b, &a);
            assert_eq!(pair_slip(&env, &a, &b), None);
            assert_eq!(
                effective(&env, &a, &b),
                40,
                "falls back to the current default"
            );

            // Removing a pair with no override is a harmless no-op.
            remove_pair(&env, &admin, &a, &b);
            assert_eq!(pair_slip(&env, &a, &b), None);
        });
    }

    #[test]
    fn test_pair_override_of_zero_is_allowed() {
        let env = Env::default();
        let (router, admin, a, b, _c) = setup_pair_slippage(&env);

        env.as_contract(&router, || {
            set_pair(&env, &admin, &a, &b, 0);

            let q = quote(&env, &a, &b, None);
            assert_eq!(q.minimum_output, q.expected_output);
        });
    }

    #[test]
    fn test_set_pair_slippage_validates_input() {
        let env = Env::default();
        let (router, admin, a, b, _c) = setup_pair_slippage(&env);
        let stranger = Address::generate(&env);
        let too_high = MAX_SLIPPAGE_BPS + 1;

        env.as_contract(&router, || {
            assert_panic_contains(
                || set_pair(&env, &admin, &a, &b, too_high),
                "InvalidSlippage",
            );
            assert_panic_contains(|| set_pair(&env, &admin, &a, &a, 10), "InvalidToken");
            assert_panic_contains(|| set_pair(&env, &stranger, &a, &b, 10), "Unauthorized");
            assert_panic_contains(|| remove_pair(&env, &stranger, &a, &b), "Unauthorized");

            // Nothing was stored by the rejected calls.
            assert_eq!(pair_slip(&env, &a, &b), None);
        });
    }

    // ==================== Real price impact (#246) ====================

    #[test]
    fn test_direct_quote_price_impact_reflects_reserves() {
        let env = Env::default();
        let (router, _admin, a, b, _c) = setup_pair_slippage(&env);
        env.as_contract(&router, || {
            // 100k into a 1M/1M pool at 30 bps: impact is real, not zero,
            // and grows with trade size.
            let small = SwapRouter::get_quote(env.clone(), a.clone(), b.clone(), 1_000, None);
            let large = quote(&env, &a, &b, None);
            assert!(large.price_impact_bps > 0);
            assert!(large.price_impact_bps > small.price_impact_bps);
            assert_eq!(large.path.price_impact_bps, large.price_impact_bps);
            // Routed entry point agrees with the direct quote on one hop.
            let direct =
                SwapRouter::get_direct_quote(env.clone(), a.clone(), b.clone(), 100_000).unwrap();
            assert_eq!(large.price_impact_bps, direct.price_impact_bps);
            assert_eq!(large.expected_output, direct.expected_output);
        });
    }

    #[test]
    fn test_routed_quote_price_impact_compounds_hops() {
        let env = Env::default();
        let router = env.register(SwapRouter, ());
        let admin = Address::generate(&env);
        let (a, b, xlm) = (
            Address::generate(&env),
            Address::generate(&env),
            Address::generate(&env),
        );
        env.as_contract(&router, || {
            let treasury = Address::generate(&env);
            SwapRouter::initialize(env.clone(), admin.clone(), treasury, xlm.clone());
            // No direct a/b pool: the route must hop a -> XLM -> b.
            add_deep_pool(&env, &admin, &a, &xlm);
            add_deep_pool(&env, &admin, &xlm, &b);

            let routed = quote(&env, &a, &b, None);
            assert_eq!(routed.path.pools.len(), 2);
            assert!(routed.price_impact_bps > 0);
            assert_eq!(routed.path.price_impact_bps, routed.price_impact_bps);
            // Two hops compound: more impact than either single hop alone.
            let one_hop =
                SwapRouter::get_direct_quote(env.clone(), a.clone(), xlm.clone(), 100_000)
                    .unwrap();
            assert!(routed.price_impact_bps > one_hop.price_impact_bps);
        });
    }
}
