import React, { useState, useEffect, useMemo, useId } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ChartSummary } from '@/components/ui/chart-summary';
import { summarizeTrend } from '@/lib/chartSummary';
import { formatIlPercent, parsePriceRatioList } from '@/lib/impermanentLossReport';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, AreaChart, Area } from 'recharts';
import { TrendingDown, TrendingUp, Calculator, Activity } from 'lucide-react';
import { YieldCalculator } from 'stellar-liquidity-yield-engine-sdk';

type DotShape = 'circle' | 'square' | 'triangle';

interface DotProps {
  cx?: number;
  cy?: number;
  stroke?: string;
}

/**
 * Build a dot renderer for a recharts line or area. Each series uses its own
 * shape, so series can be told apart without relying on color.
 */
function shapedDot(shape: DotShape) {
  const ShapedDot = ({ cx, cy, stroke }: DotProps) => {
    if (typeof cx !== 'number' || typeof cy !== 'number') return <g />;
    const r = 3;
    if (shape === 'square') {
      return <rect x={cx - r} y={cy - r} width={r * 2} height={r * 2} fill={stroke} />;
    }
    if (shape === 'triangle') {
      return <polygon points={`${cx},${cy - r - 1} ${cx - r - 1},${cy + r} ${cx + r + 1},${cy + r}`} fill={stroke} />;
    }
    return <circle cx={cx} cy={cy} r={r} fill={stroke} />;
  };
  return ShapedDot;
}

/**
 * Line and area styles. Each series has its own dash pattern (the legend shows
 * it through legendType="plainline") and lines also have their own dot shape.
 */
export const IL_SERIES = {
  impermanentLoss: { name: 'Impermanent Loss', dash: '8 3 2 3', dot: shapedDot('circle') },
  lpValue: { name: 'LP Position Value', dash: '12 4', dot: shapedDot('square') },
  holdValue: { name: 'Hold Strategy', dash: '5 5', dot: shapedDot('triangle') },
} as const;

export const IL_AREA_SERIES = {
  impermanentLoss: { name: 'Impermanent Loss', dash: '8 3 2 3' },
  cumulativeLoss: { name: 'Cumulative Effect', dash: '2 3' },
} as const;

interface ImpermanentLossChartProps {
  initialPriceRatio?: number;
  currentPriceRatio?: number;
  timeElapsed?: number;
}

export const ImpermanentLossChart: React.FC<ImpermanentLossChartProps> = ({
  initialPriceRatio = 1.0,
  currentPriceRatio = 1.0,
  timeElapsed = 0
}) => {
  const [priceRatio, setPriceRatio] = useState(currentPriceRatio.toString());
  const [initialRatio, setInitialRatio] = useState(initialPriceRatio.toString());
  const [elapsedDays, setElapsedDays] = useState(timeElapsed);
  const [closedRatiosInput, setClosedRatiosInput] = useState('');
  const [volatility, setVolatility] = useState('20');
  const [timePeriod, setTimePeriod] = useState('30');
  const [simulations, setSimulations] = useState(1000);
  const [simulationData, setSimulationData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [historicalData, setHistoricalData] = useState<Array<{ timestamp: number; priceRatio: number; ilPercent: number }>>([]);
  const [useHistorical, setUseHistorical] = useState(false);
  const parsedClosures = useMemo(() => parsePriceRatioList(closedRatiosInput), [closedRatiosInput]);

  // Calculate current IL
  const currentIL = useMemo(() => {
    const ratio = parseFloat(priceRatio) || 1.0;
    const initial = parseFloat(initialRatio) || 1.0;
    return YieldCalculator.calculateImpermanentLoss(initial, ratio, elapsedDays);
  }, [priceRatio, initialRatio, elapsedDays]);

  const ilBreakdown = useMemo(() => YieldCalculator.calculateImpermanentLossBreakdown(
    Number(initialRatio), Number(priceRatio), parsedClosures.values, elapsedDays,
  ), [initialRatio, priceRatio, parsedClosures.values, elapsedDays]);

  // Generate chart data for different price ratios
  const chartData = useMemo(() => {
    const data = [];
    const initial = parseFloat(initialRatio) || 1.0;
    
    for (let ratio = 0.2; ratio <= 3.0; ratio += 0.1) {
      const il = YieldCalculator.calculateImpermanentLoss(initial, ratio, 0);
      data.push({
        priceRatio: ratio,
        impermanentLoss: il.ilPercent,
        holdValue: 100, // Hold strategy value
        lpValue: 100 * (1 + il.ilPercent / 100) // LP value with IL
      });
    }
    
    return data;
  }, [initialRatio]);

  // Generate time series data
  const timeSeriesData = useMemo(() => {
    if (useHistorical && historicalData.length > 0) {
      return historicalData.map((point) => ({
        day: Math.floor((point.timestamp - (historicalData[0]?.timestamp || point.timestamp)) / (24 * 60 * 60 * 1000)),
        priceRatio: point.priceRatio,
        impermanentLoss: point.ilPercent,
        cumulativeLoss: point.ilPercent,
      }));
    }

    const data = [];
    const initial = parseFloat(initialRatio) || 1.0;
    const current = parseFloat(priceRatio) || 1.0;
    
    for (let day = 0; day <= 365; day += 7) {
      const ratio = initial + (current - initial) * (day / 365);
      const il = YieldCalculator.calculateImpermanentLoss(initial, ratio, day);
      data.push({
        day,
        priceRatio: ratio,
        impermanentLoss: il.ilPercent,
        cumulativeLoss: il.ilPercent // IL is a one-time deviation, not a linear daily accrual
      });
    }
    
    return data;
  }, [priceRatio, initialRatio, historicalData, useHistorical]);

  const runSimulation = async () => {
    try {
      setLoading(true);
      
      const initial = parseFloat(initialRatio) || 1.0;
      const vol = parseFloat(volatility) || 20;
      const period = parseInt(timePeriod) || 30;
      const sims = parseInt(simulations) || 1000;
      
      const result = YieldCalculator.simulateImpermanentLoss(
        initial,
        vol,
        period,
        sims
      );
      
      setSimulationData(result);
    } catch (error) {
      console.error('Simulation failed:', error);
    } finally {
      setLoading(false);
    }
  };

  const fetchHistoricalData = async () => {
    try {
      setLoading(true);
      
      // Issue #133: fetch real price history from an off-chain indexer / API
      // Replace this mock with an actual endpoint once history is indexed.
      const response = await fetch('/api/price-history?pair=TOKEN_A/TOKEN_B&days=365');
      const json = await response.json();
      
      const initial = parseFloat(initialRatio) || 1.0;
      const computed = YieldCalculator.computeHistoricalImpermanentLoss(initial, json.prices);
      setHistoricalData(computed);
      setUseHistorical(true);
    } catch (error) {
      console.error('Failed to fetch historical IL data:', error);
    } finally {
      setLoading(false);
    }
  };

  const formatPercent = (value: number) => `${value.toFixed(2)}%`;
  const formatRatio = (value: number) => value.toFixed(2);

  const ratioChartId = useId();
  const timelineChartId = useId();

  const ratioSummary = useMemo(
    () =>
      ([
        ['Impermanent loss', 'impermanentLoss'],
        ['LP position value', 'lpValue'],
        ['Hold strategy value', 'holdValue'],
      ] as const)
        .map(([label, key]) =>
          summarizeTrend({
            label,
            points: chartData.map((row) => ({ x: `price ratio ${row.priceRatio.toFixed(2)}`, y: row[key] })),
            format: (value) => `${value.toFixed(2)}%`,
            neutral: true,
          }),
        )
        .join(' '),
    [chartData],
  );

  const timelineSummary = useMemo(
    () =>
      ([
        ['Impermanent loss', 'impermanentLoss'],
        ['Cumulative effect', 'cumulativeLoss'],
      ] as const)
        .map(([label, key]) =>
          summarizeTrend({
            label,
            points: timeSeriesData.map((row) => ({ x: `day ${row.day}`, y: row[key] })),
            format: (value) => `${value.toFixed(2)}%`,
            neutral: true,
          }),
        )
        .join(' '),
    [timeSeriesData],
  );

  return (
    <Card className="w-full max-w-6xl mx-auto">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <TrendingDown className="h-6 w-6" />
          Impermanent Loss Analysis
        </CardTitle>
      </CardHeader>
      
      <CardContent>
        <Tabs defaultValue="current" className="w-full">
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="current">Current IL</TabsTrigger>
            <TabsTrigger value="chart">IL Chart</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
            <TabsTrigger value="simulation">Monte Carlo</TabsTrigger>
          </TabsList>

          <TabsContent value="current" className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div>
                  <Label htmlFor="initial-ratio">Initial Price Ratio</Label>
                  <Input
                    id="initial-ratio"
                    type="number"
                    step="0.1"
                    value={initialRatio}
                    onChange={(e) => setInitialRatio(e.target.value)}
                  />
                </div>
                
                <div>
                  <Label htmlFor="current-ratio">Current Price Ratio</Label>
                  <Input
                    id="current-ratio"
                    type="number"
                    step="0.1"
                    value={priceRatio}
                    onChange={(e) => setPriceRatio(e.target.value)}
                  />
                </div>
                
                <div>
                  <Label htmlFor="time-elapsed">Time Elapsed (days)</Label>
                  <Input
                    id="time-elapsed"
                    type="number"
                    value={elapsedDays}
                    onChange={(e) => setElapsedDays(parseInt(e.target.value) || 0)}
                  />
                </div>

                <div>
                  <Label htmlFor="closed-ratios">Closed Price Ratios</Label>
                  <Input id="closed-ratios" placeholder="e.g. 1.25, 0.9" value={closedRatiosInput} onChange={(e) => setClosedRatiosInput(e.target.value)} />
                  {parsedClosures.invalidEntries.length > 0 && (
                    <p className="text-sm text-amber-700" role="status">Ignored invalid ratios: {parsedClosures.invalidEntries.join(', ')}</p>
                  )}
                </div>
              </div>
              
              <div className="space-y-4">
                <Card>
                  <CardContent className="p-4">
                    <h3 className="text-lg font-semibold mb-2">Impermanent Loss Breakdown</h3>
                    <dl className="space-y-2">
                      <div className="flex justify-between"><dt>Realized IL</dt><dd className="font-bold text-red-600">{formatIlPercent(ilBreakdown.realizedIlPercent)}</dd></div>
                      <div className="flex justify-between"><dt>Unrealized IL</dt><dd className="font-bold text-red-600">{formatIlPercent(ilBreakdown.unrealizedIlPercent)}</dd></div>
                      <div className="flex justify-between border-t pt-2"><dt>Total IL</dt><dd className="font-bold">{formatIlPercent(ilBreakdown.totalIlPercent)}</dd></div>
                    </dl>
                    <div className="text-sm text-gray-500 mt-2">Realized IL is locked in at each closed ratio; unrealized IL is marked from the latest exit to the current ratio.</div>
                  </CardContent>
                </Card>
                
                <Card>
                  <CardContent className="p-4">
                    <h3 className="text-lg font-semibold mb-2">Price Change</h3>
                    <div className="text-2xl font-bold">
                      {formatRatio(currentIL.currentPriceRatio / currentIL.initialPriceRatio)}x
                    </div>
                    <div className="text-sm text-gray-500 mt-1">
                      From {formatRatio(currentIL.initialPriceRatio)} to {formatRatio(currentIL.currentPriceRatio)}
                    </div>
                  </CardContent>
                </Card>
              </div>
            </div>
          </TabsContent>

          <TabsContent value="chart" className="space-y-4">
            <div
              className="h-96"
              role="img"
              aria-label="Line chart of impermanent loss, LP position value and hold strategy value across price ratios."
              aria-describedby={ratioChartId}
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis 
                    dataKey="priceRatio" 
                    label={{ value: 'Price Ratio', position: 'insideBottom', offset: -5 }}
                  />
                  <YAxis 
                    label={{ value: 'Value / Loss (%)', angle: -90, position: 'insideLeft' }}
                  />
                  <Tooltip 
                    formatter={(value: number) => formatPercent(value)}
                    labelFormatter={(label) => `Price Ratio: ${formatRatio(label)}`}
                  />
                  <Legend />
                  <Line 
                    type="monotone" 
                    dataKey="impermanentLoss" 
                    stroke="#ef4444" 
                    strokeWidth={2}
                    strokeDasharray={IL_SERIES.impermanentLoss.dash}
                    legendType="plainline"
                    dot={IL_SERIES.impermanentLoss.dot}
                    name={IL_SERIES.impermanentLoss.name}
                  />
                  <Line 
                    type="monotone" 
                    dataKey="lpValue" 
                    stroke="#3b82f6" 
                    strokeWidth={2}
                    strokeDasharray={IL_SERIES.lpValue.dash}
                    legendType="plainline"
                    dot={IL_SERIES.lpValue.dot}
                    name={IL_SERIES.lpValue.name}
                  />
                  <Line 
                    type="monotone" 
                    dataKey="holdValue" 
                    stroke="#10b981" 
                    strokeWidth={2}
                    strokeDasharray={IL_SERIES.holdValue.dash}
                    legendType="plainline"
                    dot={IL_SERIES.holdValue.dot}
                    name={IL_SERIES.holdValue.name}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
            
            <ChartSummary
              id={ratioChartId}
              summary={ratioSummary}
              table={{
                caption: 'Impermanent loss, LP position value and hold strategy value by price ratio',
                headers: ['Price ratio', 'Impermanent loss', 'LP position value', 'Hold strategy value'],
                rows: chartData.map((row) => ({
                  header: formatRatio(row.priceRatio),
                  cells: [row.impermanentLoss, row.lpValue, row.holdValue].map(formatPercent),
                })),
              }}
            />

            <div className="text-sm text-gray-600">
              <p>This chart shows impermanent loss across different price ratios.</p>
              <p>The dash-dot line with circles shows the loss percentage, while the long-dash line with squares shows the LP position value relative to holding. The short-dash line with triangles is the hold strategy.</p>
            </div>
          </TabsContent>

          <TabsContent value="timeline" className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-sm text-gray-600">
                <p>This chart shows how impermanent loss evolves over time based on the current price trajectory.</p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant={useHistorical ? "default" : "outline"}
                  size="sm"
                  onClick={fetchHistoricalData}
                  disabled={loading}
                >
                  {loading ? 'Loading...' : 'Fetch Historical IL'}
                </Button>
                <Button
                  variant={!useHistorical ? "default" : "outline"}
                  size="sm"
                  onClick={() => setUseHistorical(false)}
                >
                  Use Simulation
                </Button>
              </div>
            </div>
            <div
              className="h-96"
              role="img"
              aria-label="Area chart of impermanent loss and cumulative effect over time."
              aria-describedby={timelineChartId}
            >
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={timeSeriesData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis 
                    dataKey="day" 
                    label={{ value: 'Days', position: 'insideBottom', offset: -5 }}
                  />
                  <YAxis 
                    label={{ value: 'Loss (%)', angle: -90, position: 'insideLeft' }}
                  />
                  <Tooltip 
                    formatter={(value: number) => formatPercent(value)}
                    labelFormatter={(label) => `Day ${label}`}
                  />
                  <Legend />
                  <Area 
                    type="monotone" 
                    dataKey="impermanentLoss" 
                    stroke="#ef4444" 
                    fill="#ef4444"
                    fillOpacity={0.3}
                    strokeDasharray={IL_AREA_SERIES.impermanentLoss.dash}
                    legendType="plainline"
                    name={IL_AREA_SERIES.impermanentLoss.name}
                  />
                  <Area 
                    type="monotone" 
                    dataKey="cumulativeLoss" 
                    stroke="#f59e0b" 
                    fill="#f59e0b"
                    fillOpacity={0.3}
                    strokeDasharray={IL_AREA_SERIES.cumulativeLoss.dash}
                    legendType="plainline"
                    name={IL_AREA_SERIES.cumulativeLoss.name}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            
            <ChartSummary
              id={timelineChartId}
              summary={timelineSummary}
              table={{
                caption: 'Impermanent loss and cumulative effect by day',
                headers: ['Day', 'Impermanent loss', 'Cumulative effect'],
                rows: timeSeriesData.map((row) => ({
                  header: String(row.day),
                  cells: [row.impermanentLoss, row.cumulativeLoss].map(formatPercent),
                })),
              }}
            />

            <div className="text-sm text-gray-600">
              <p>This chart shows how impermanent loss evolves over time based on the current price trajectory.</p>
            </div>
          </TabsContent>

          <TabsContent value="simulation" className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <Label htmlFor="volatility">Volatility (%)</Label>
                <Input
                  id="volatility"
                  type="number"
                  value={volatility}
                  onChange={(e) => setVolatility(e.target.value)}
                />
              </div>
              
              <div>
                <Label htmlFor="time-period">Time Period (days)</Label>
                <Input
                  id="time-period"
                  type="number"
                  value={timePeriod}
                  onChange={(e) => setTimePeriod(e.target.value)}
                />
              </div>
              
              <div>
                <Label htmlFor="simulations">Simulations</Label>
                <Input
                  id="simulations"
                  type="number"
                  value={simulations}
                  onChange={(e) => setSimulations(e.target.value)}
                />
              </div>
              
              <div className="flex items-end">
                <Button 
                  onClick={runSimulation}
                  disabled={loading}
                  className="w-full"
                >
                  {loading ? (
                    <>
                      <Activity className="h-4 w-4 mr-2 animate-spin" />
                      Running...
                    </>
                  ) : (
                    <>
                      <Calculator className="h-4 w-4 mr-2" />
                      Run Simulation
                    </>
                  )}
                </Button>
              </div>
            </div>
            
            {simulationData && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Card>
                  <CardContent className="p-4">
                    <h3 className="text-lg font-semibold mb-2">Average IL</h3>
                    <div className="text-2xl font-bold text-yellow-600">
                      {formatPercent(simulationData.averageIl)}
                    </div>
                  </CardContent>
                </Card>
                
                <Card>
                  <CardContent className="p-4">
                    <h3 className="text-lg font-semibold mb-2">Worst Case IL</h3>
                    <div className="text-2xl font-bold text-red-600">
                      {formatPercent(simulationData.worstCaseIl)}
                    </div>
                  </CardContent>
                </Card>
                
                <Card>
                  <CardContent className="p-4">
                    <h3 className="text-lg font-semibold mb-2">Best Case IL</h3>
                    <div className="text-2xl font-bold text-green-600">
                      {formatPercent(simulationData.bestCaseIl)}
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
};
